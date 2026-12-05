import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { PACKAGE_NAME } from "../../../shared/index.js";
import { buildBaseGitEnv, ensureGitVersion, runGit } from "./git-exec.js";
import { VcsError, type Workspace } from "./types.js";

/** Number of leading hex characters taken from the SHA-256 hash of `workspace.path` (DS1). */
const WORKSPACE_HASH_HEX_LENGTH = 16;

/** Directory segment under the user data root containing lcr's per-Workspace data folders. */
const WORKSPACES_DIR_NAME = "workspaces";

/** Expected number of output lines from the Workspace `git rev-parse` query. */
const REV_PARSE_FIELD_COUNT = 5;

/**
 * Resolves the git Workspace containing `cwd`, validating git >= 2.30 and canonicalizing
 * worktree and repository metadata paths through symlinks (W1, W7, C9).
 *
 * Precondition: `cwd` points to an existing directory on disk.
 * Side effects: Checks `git --version` (once per process per `PATH`) and invokes `git rev-parse`.
 *
 * @param cwd - Working directory from which to locate the containing git worktree.
 * @param env - Optional environment variables for locating `git`; defaults to `process.env`.
 * @returns Canonical `Workspace` paths (`path`, `gitDir`, `commonDir`, `indexPath`, `objectsDir`).
 * @throws {VcsError} With `"git-missing"`, `"git-too-old"`, `"not-a-repo"`, `"io-failed"`, or `"git-failed"`.
 */
export async function resolveWorkspace(
	cwd: string,
	env: NodeJS.ProcessEnv = process.env,
): Promise<Workspace> {
	await ensureGitVersion(env);

	const resolvedCwd = await canonicalizeExistingPath(
		cwd,
		`working directory "${cwd}"`,
	);

	// Avoid `--path-format=absolute` (introduced in git 2.31) to preserve git >= 2.30 support (C9).
	const result = await runGit(
		[
			"rev-parse",
			"--show-toplevel",
			"--git-dir",
			"--git-common-dir",
			"--git-path",
			"index",
			"--git-path",
			"objects",
		],
		{
			cwd: resolvedCwd,
			env: buildBaseGitEnv(env),
		},
	);

	if (result.exitCode !== 0) {
		throw classifyRevParseFailure(cwd, result.exitCode, result.stderr);
	}

	const fields = parseRevParseFields(result.stdout, cwd);
	const [rawTopLevel, rawGitDir, rawCommonDir, rawIndexPath, rawObjectsDir] =
		fields;

	const [workspacePath, gitDir, commonDir, indexPath, objectsDir] =
		await Promise.all([
			canonicalizeExistingPath(
				path.resolve(resolvedCwd, rawTopLevel),
				`workspace top-level for "${cwd}"`,
			),
			canonicalizeExistingPath(
				path.resolve(resolvedCwd, rawGitDir),
				`git directory for "${cwd}"`,
			),
			canonicalizeExistingPath(
				path.resolve(resolvedCwd, rawCommonDir),
				`git common directory for "${cwd}"`,
			),
			canonicalizePathOrParent(
				path.resolve(resolvedCwd, rawIndexPath),
				`git index path for "${cwd}"`,
			),
			canonicalizePathOrParent(
				path.resolve(resolvedCwd, rawObjectsDir),
				`git objects directory for "${cwd}"`,
			),
		]);

	return {
		path: workspacePath,
		gitDir,
		commonDir,
		indexPath,
		objectsDir,
	};
}

/**
 * Computes the per-Workspace data directory path `$XDG_DATA_HOME/lcr/workspaces/<hash16>` (DS1),
 * falling back to platform-standard user data directories when `XDG_DATA_HOME` is unset or empty.
 *
 * Precondition: `workspace.path` is the canonical path of the Workspace.
 *
 * @param workspace - Workspace descriptor supplying the canonical `path`.
 * @param env - Optional environment variables (`XDG_DATA_HOME`, `HOME`, `LOCALAPPDATA`, `USERPROFILE`).
 * @param platform - Optional target platform override; defaults to `process.platform`.
 * @returns Absolute path of the Workspace's data directory.
 */
export function workspaceDataDir(
	workspace: Pick<Workspace, "path">,
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
): string {
	const dataRoot = resolveUserDataRoot(env, platform);
	const hash = createHash("sha256")
		.update(workspace.path)
		.digest("hex")
		.slice(0, WORKSPACE_HASH_HEX_LENGTH);
	return path.join(dataRoot, PACKAGE_NAME, WORKSPACES_DIR_NAME, hash);
}

/**
 * Resolves the user data root following DS1 and XDG Base Directory conventions.
 */
function resolveUserDataRoot(
	env: NodeJS.ProcessEnv,
	platform: NodeJS.Platform,
): string {
	const xdgDataHome = env.XDG_DATA_HOME;
	if (xdgDataHome !== undefined && xdgDataHome.length > 0) {
		return xdgDataHome;
	}

	const home = resolveHomeDir(env, platform);
	if (platform === "darwin") {
		return path.join(home, "Library", "Application Support");
	}
	if (platform === "win32") {
		const localAppData = env.LOCALAPPDATA;
		return localAppData !== undefined && localAppData.length > 0
			? localAppData
			: path.join(home, "AppData", "Local");
	}
	return path.join(home, ".local", "share");
}

/**
 * Resolves the user home directory from `env` before falling back to `os.homedir()`.
 */
function resolveHomeDir(
	env: NodeJS.ProcessEnv,
	platform: NodeJS.Platform,
): string {
	if (env.HOME !== undefined && env.HOME.length > 0) {
		return env.HOME;
	}
	if (
		platform === "win32" &&
		env.USERPROFILE !== undefined &&
		env.USERPROFILE.length > 0
	) {
		return env.USERPROFILE;
	}
	return homedir();
}

/**
 * Canonicalizes an existing path through symlinks, wrapping filesystem failures as `VcsError("io-failed")`.
 */
async function canonicalizeExistingPath(
	targetPath: string,
	description: string,
): Promise<string> {
	try {
		return await realpath(targetPath);
	} catch (error) {
		throw new VcsError(
			"io-failed",
			`Failed to canonicalize ${description} at "${targetPath}".`,
			{ cause: error },
		);
	}
}

/**
 * Canonicalizes `targetPath` when it exists, or canonicalizes its parent directory when
 * `targetPath` does not yet exist (for example `.git/index` in a fresh repo with no commits).
 */
async function canonicalizePathOrParent(
	targetPath: string,
	description: string,
): Promise<string> {
	try {
		return await realpath(targetPath);
	} catch (error) {
		if (!isEnoentError(error)) {
			throw new VcsError(
				"io-failed",
				`Failed to canonicalize ${description} at "${targetPath}".`,
				{ cause: error },
			);
		}
	}

	const parentDir = path.dirname(targetPath);
	const canonicalParent = await canonicalizeExistingPath(
		parentDir,
		`parent of ${description}`,
	);
	return path.join(canonicalParent, path.basename(targetPath));
}

/**
 * Maps a non-zero `git rev-parse` exit to `"not-a-repo"` or `"git-failed"`.
 */
function classifyRevParseFailure(
	cwd: string,
	exitCode: number,
	stderrBuffer: Buffer,
): VcsError {
	const stderr = stderrBuffer.toString("utf8").trim();
	const normalized = stderr.toLowerCase();
	if (
		exitCode === 128 ||
		normalized.includes("not a git repository") ||
		normalized.includes("must be run in a work tree")
	) {
		return new VcsError(
			"not-a-repo",
			`"${cwd}" is not inside a git repository worktree.${stderr ? ` (${stderr})` : ""}`,
		);
	}
	return new VcsError(
		"git-failed",
		`git rev-parse failed in "${cwd}" (exit ${exitCode})${stderr ? `: ${stderr}` : ""}.`,
	);
}

/**
 * Parses and validates the 5 newline-delimited path fields returned by `git rev-parse`.
 */
function parseRevParseFields(
	stdout: Buffer,
	cwd: string,
): readonly [string, string, string, string, string] {
	const raw = stdout.toString("utf8").replace(/\r?\n$/, "");
	const lines = raw.split(/\r?\n/);
	if (
		lines.length !== REV_PARSE_FIELD_COUNT ||
		lines.some((line) => line.length === 0)
	) {
		throw new VcsError(
			"git-failed",
			`Unexpected git rev-parse output in "${cwd}": expected ${REV_PARSE_FIELD_COUNT} paths, got ${lines.length}.`,
		);
	}
	return lines as unknown as readonly [string, string, string, string, string];
}

/**
 * Checks whether a caught value is a filesystem `ENOENT` error.
 */
function isEnoentError(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		(error as { readonly code?: unknown }).code === "ENOENT"
	);
}
