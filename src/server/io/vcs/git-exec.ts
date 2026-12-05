import { execFile } from "node:child_process";
import { VcsError, type VcsErrorCode, type Workspace } from "./types.js";

/** Minimum supported git major version (C9). */
const MIN_GIT_MAJOR = 2;

/** Minimum supported git minor version within `MIN_GIT_MAJOR` (C9). */
const MIN_GIT_MINOR = 30;

/** Upper bound for buffered stdout/stderr from a single git subprocess (64 MiB). */
const GIT_MAX_BUFFER_BYTES = 64 * 1024 * 1024;

/**
 * Git environment variables stripped from inherited environments so ambient git hooks,
 * external diff drivers, or parent repository overrides cannot alter subprocess behavior.
 */
const STRIPPED_GIT_ENV_KEYS = [
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_COMMON_DIR",
	"GIT_INDEX_FILE",
	"GIT_OBJECT_DIRECTORY",
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_EXTERNAL_DIFF",
	"GIT_DIFF_OPTS",
	"GIT_CONFIG_PARAMETERS",
	"GIT_PREFIX",
	"LANGUAGE",
] as const;

/** Pattern matching the major and minor version numbers in `git --version` output. */
const GIT_VERSION_PATTERN = /\bgit version (\d+)\.(\d+)/i;

/** Cached process-wide verification promise keyed by `PATH` value. */
let verifiedGitCache: {
	readonly pathKey: string;
	readonly promise: Promise<void>;
} | null = null;

/**
 * Raw buffered output and exit status from a git subprocess invocation.
 */
export type GitExecResult = {
	/** Process exit code (`0` for success). */
	readonly exitCode: number;
	/** Raw stdout bytes produced by git. */
	readonly stdout: Buffer;
	/** Raw stderr bytes produced by git. */
	readonly stderr: Buffer;
};

/**
 * Options controlling how a git subprocess is invoked.
 */
export type RunGitOptions = {
	/** Working directory for git, or `undefined` to inherit the current process directory. */
	readonly cwd?: string;
	/** Sanitized environment variables passed to the git process. */
	readonly env: NodeJS.ProcessEnv;
	/** Optional data written to git's stdin stream before closing it. */
	readonly stdin?: string | Buffer;
};

/**
 * Builds a sanitized environment for git commands outside a Workspace object store
 * (`--version`, `rev-parse`), stripping ambient overrides and disabling optional locks (C1).
 *
 * @param sourceEnv - Optional source environment variables; defaults to `process.env`.
 * @returns Cloned environment with `GIT_OPTIONAL_LOCKS=0` and `LC_ALL=C`.
 */
export function buildBaseGitEnv(
	sourceEnv?: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...(sourceEnv ?? process.env) };
	for (const key of STRIPPED_GIT_ENV_KEYS) {
		delete env[key];
	}
	env.GIT_OPTIONAL_LOCKS = "0";
	env.LC_ALL = "C";
	return env;
}

/**
 * Builds the isolated environment for Workspace git operations, pointing git at lcr's
 * scratch index and private object directory while keeping the real repo read-only (C1, ADR 0005).
 *
 * @param workspace - Resolved Workspace paths.
 * @param scratchIndexPath - Private scratch index file path inside lcr's data dir.
 * @param privateObjectsDir - Private objects directory inside lcr's data dir.
 * @param sourceEnv - Optional source environment variables; defaults to `process.env`.
 * @returns Sanitized environment configured for private index and object writes.
 */
export function buildWorkspaceGitEnv(
	workspace: Workspace,
	scratchIndexPath: string,
	privateObjectsDir: string,
	sourceEnv?: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
	const env = buildBaseGitEnv(sourceEnv);
	env.GIT_DIR = workspace.gitDir;
	env.GIT_WORK_TREE = workspace.path;
	env.GIT_INDEX_FILE = scratchIndexPath;
	env.GIT_OBJECT_DIRECTORY = privateObjectsDir;
	env.GIT_ALTERNATE_OBJECT_DIRECTORIES = formatAlternateObjectDir(
		workspace.objectsDir,
	);
	return env;
}

/**
 * Verifies once per process (and per `PATH` value) that `git` >= 2.30 is available (C9).
 *
 * Precondition: `sourceEnv` contains the `PATH` to inspect when overridden.
 * Side effects: Spawns `git --version` on the first check for a given `PATH` and memoizes the result.
 *
 * @param sourceEnv - Optional source environment variables; defaults to `process.env`.
 * @throws {VcsError} With `"git-missing"` if `git` cannot be spawned or `"git-too-old"` if version < 2.30.
 */
export function ensureGitVersion(sourceEnv?: NodeJS.ProcessEnv): Promise<void> {
	const effectiveEnv = sourceEnv ?? process.env;
	const pathKey = effectiveEnv.PATH ?? "";
	if (verifiedGitCache !== null && verifiedGitCache.pathKey === pathKey) {
		return verifiedGitCache.promise;
	}

	const entry: { readonly pathKey: string; readonly promise: Promise<void> } = {
		pathKey,
		promise: checkGitVersion(sourceEnv).catch((error: unknown) => {
			if (verifiedGitCache === entry) {
				verifiedGitCache = null;
			}
			throw error;
		}),
	};
	verifiedGitCache = entry;
	return entry.promise;
}

/**
 * Executes `git` directly via `execFile` (never a shell) and returns exit status plus raw buffers.
 *
 * Precondition: `args` contains literal git CLI arguments and `options.env` includes `GIT_OPTIONAL_LOCKS=0`.
 * Side effects: Spawns a `git` child process and optionally writes `options.stdin` to it.
 *
 * @param args - Argument list passed directly to `git`.
 * @param options - Working directory, environment, and optional stdin payload.
 * @returns Exit code and buffered stdout/stderr (including non-zero exit codes).
 * @throws {VcsError} With `"git-missing"` on `ENOENT` without `cwd`, or `"git-failed"` on spawn/signal errors.
 */
export function runGit(
	args: readonly string[],
	options: RunGitOptions,
): Promise<GitExecResult> {
	return new Promise((resolve, reject) => {
		const child = execFile(
			"git",
			[...args],
			{
				cwd: options.cwd,
				env: options.env,
				encoding: "buffer",
				maxBuffer: GIT_MAX_BUFFER_BYTES,
			},
			(error, stdout, stderr) => {
				if (error === null) {
					resolve({ exitCode: 0, stdout, stderr });
					return;
				}

				const exitCode = extractNumericExitCode(error);
				if (exitCode !== null) {
					resolve({ exitCode, stdout, stderr });
					return;
				}

				const errnoCode = extractErrnoCode(error);
				if (errnoCode === "ENOENT" && options.cwd === undefined) {
					reject(
						new VcsError(
							"git-missing",
							"git was not found on PATH; lcr needs git ≥ 2.30 on PATH.",
							{ cause: error },
						),
					);
					return;
				}

				const subcommand = args[0] ?? "(no args)";
				const code: VcsErrorCode = "git-failed";
				reject(
					new VcsError(
						code,
						`Failed to execute git ${subcommand}: ${error.message}`,
						{ cause: error },
					),
				);
			},
		);

		if (options.stdin !== undefined) {
			child.stdin?.end(options.stdin);
		}
	});
}

/**
 * Runs `git --version` with `cwd: undefined` and enforces `MIN_GIT_MAJOR`.`MIN_GIT_MINOR`.
 */
async function checkGitVersion(sourceEnv?: NodeJS.ProcessEnv): Promise<void> {
	const result = await runGit(["--version"], {
		env: buildBaseGitEnv(sourceEnv),
	});
	if (result.exitCode !== 0) {
		const stderr = result.stderr.toString("utf8").trim();
		const suffix = stderr.length > 0 ? ` (${stderr})` : "";
		throw new VcsError(
			"git-too-old",
			`Failed to inspect git version (exit ${result.exitCode}); lcr needs git ≥ 2.30 on PATH.${suffix}`,
		);
	}

	const output = result.stdout.toString("utf8").trim();
	const match = GIT_VERSION_PATTERN.exec(output);
	if (match === null) {
		throw new VcsError(
			"git-too-old",
			`Unrecognized git --version output "${output}"; lcr needs git ≥ 2.30 on PATH.`,
		);
	}

	const major = Number(match[1]);
	const minor = Number(match[2]);
	if (
		!Number.isInteger(major) ||
		!Number.isInteger(minor) ||
		major < MIN_GIT_MAJOR ||
		(major === MIN_GIT_MAJOR && minor < MIN_GIT_MINOR)
	) {
		throw new VcsError(
			"git-too-old",
			`Found git ${major}.${minor}; lcr needs git ≥ 2.30 on PATH.`,
		);
	}
}

/**
 * Formats an alternate object directory entry so POSIX colons or quotes do not split it.
 */
function formatAlternateObjectDir(objectsDir: string): string {
	if (process.platform === "win32") {
		return objectsDir;
	}
	if (!objectsDir.includes(":") && !objectsDir.includes('"')) {
		return objectsDir;
	}
	const escaped = objectsDir.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
	return `"${escaped}"`;
}

/**
 * Extracts a numeric process exit code from an `execFile` error, or `null` for spawn/signal errors.
 */
function extractNumericExitCode(error: Error): number | null {
	if (!("code" in error)) {
		return null;
	}
	const code = (error as { readonly code?: unknown }).code;
	return typeof code === "number" ? code : null;
}

/**
 * Extracts a string errno code (such as `"ENOENT"`) from an error if present.
 */
function extractErrnoCode(error: Error): string | null {
	if (!("code" in error)) {
		return null;
	}
	const code = (error as { readonly code?: unknown }).code;
	return typeof code === "string" ? code : null;
}
