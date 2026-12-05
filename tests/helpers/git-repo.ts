import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	readlink,
	realpath,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Default initial branch configured for temporary test repositories. */
const DEFAULT_INITIAL_BRANCH = "main";

/** Prefix used when a linked worktree's `.git` file points to its worktree git dir. */
const GITDIR_POINTER_PREFIX = "gitdir:";

/**
 * Single commit specification passed to `makeRepo`.
 */
export type RepoCommit = {
	/** Commit message recorded via `git commit --allow-empty`. */
	readonly message: string;
	/** File creations, overwrites, or deletions (`null`) staged into this commit. */
	readonly files: Readonly<Record<string, string | Buffer | null>>;
};

/**
 * Options controlling initial repository setup in `makeRepo`.
 */
export type MakeRepoOptions = {
	/** Ordered list of commits created before applying uncommitted `files`. */
	readonly commits?: readonly RepoCommit[];
	/** Uncommitted working-tree file writes or deletions (`null`) applied after `commits`. */
	readonly files?: Readonly<Record<string, string | Buffer | null>>;
	/** Git object format (`"sha1"` or `"sha256"`); defaults to git's default (`"sha1"`). */
	readonly objectFormat?: "sha1" | "sha256";
	/** Initial branch name passed to `git init -b`; defaults to `"main"`. */
	readonly initialBranch?: string;
};

/**
 * Temporary git repository handle returned by `makeRepo`.
 */
export type RepoHandle = {
	/** Symlink-resolved absolute path of the repository working tree root. */
	readonly dir: string;
	/** Symlink-resolved absolute path of the repository `.git` directory. */
	readonly gitDir: string;
	/**
	 * Executes a git command inside the test repository (for test setup and assertions).
	 *
	 * @param args - Arguments passed to `git`.
	 * @param options - Optional working directory and environment overrides.
	 * @returns Stdout string decoded as UTF-8.
	 */
	git(
		args: readonly string[],
		options?: { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv },
	): Promise<string>;
	/**
	 * Writes or overwrites a working-tree file relative to `dir`, creating parent directories.
	 *
	 * @param relPath - Repository-relative file path.
	 * @param content - UTF-8 string or raw binary Buffer content.
	 */
	writeFile(relPath: string, content: string | Buffer): Promise<void>;
	/**
	 * Removes a working-tree file relative to `dir` if it exists.
	 *
	 * @param relPath - Repository-relative file path.
	 */
	removeFile(relPath: string): Promise<void>;
	/**
	 * Recursively deletes the temporary repository directory.
	 */
	cleanup(): Promise<void>;
};

/**
 * Creates a temporary git repository populated with optional commits and uncommitted files.
 *
 * Side effects: Creates a temp directory under `os.tmpdir()`, runs `git init`, configures
 * repo-local committer identity, writes commits and uncommitted files, and returns `cleanup()`.
 *
 * @param options - Optional commits, uncommitted working-tree files, object format, and branch name.
 * @returns Handle with canonical `dir`/`gitDir` paths and repo manipulation helpers.
 */
export async function makeRepo(
	options: MakeRepoOptions = {},
): Promise<RepoHandle> {
	const rawDir = await mkdtemp(path.join(tmpdir(), "lcr-test-repo-"));
	try {
		const dir = await realpath(rawDir);
		const branch = options.initialBranch ?? DEFAULT_INITIAL_BRANCH;
		const initArgs = ["init", "-b", branch];
		if (options.objectFormat !== undefined) {
			initArgs.push(`--object-format=${options.objectFormat}`);
		}

		await runSetupGit(initArgs, dir);
		await runSetupGit(["config", "user.name", "LCR Test"], dir);
		await runSetupGit(["config", "user.email", "lcr-test@example.com"], dir);
		await runSetupGit(["config", "commit.gpgsign", "false"], dir);

		const gitDir = await realpath(path.join(dir, ".git"));

		for (const commit of options.commits ?? []) {
			await applyWorkingTreeFiles(dir, commit.files);
			await runSetupGit(["add", "-A"], dir);
			await runSetupGit(["commit", "--allow-empty", "-m", commit.message], dir);
		}

		if (options.files !== undefined) {
			await applyWorkingTreeFiles(dir, options.files);
		}

		return {
			dir,
			gitDir,
			git: (args, runOptions) =>
				runSetupGit(args, runOptions?.cwd ?? dir, runOptions?.env),
			writeFile: (relPath, content) => writeRepoFile(dir, relPath, content),
			removeFile: (relPath) => rm(path.join(dir, relPath), { force: true }),
			cleanup: () => rm(dir, { recursive: true, force: true }),
		};
	} catch (error) {
		await rm(rawDir, { recursive: true, force: true });
		throw new Error("Failed to create temporary git test repository.", {
			cause: error,
		});
	}
}

/**
 * Runs `fn` and verifies that the repository's index, refs, `HEAD`, and `.git/objects`
 * remain byte-for-byte identical before and after `fn` executes (C1).
 *
 * Precondition: `repo` is a `RepoHandle` or a path to a git repository / worktree root.
 *
 * @param repo - Repository handle or root directory path to snapshot before and after `fn`.
 * @param fn - Operation under test (sync or async).
 * @returns The exact return value of `fn()` when no repository mutation occurred.
 * @throws {Error} Listing every added, removed, or modified `.git` entry if anything changed.
 */
export async function assertRepoUntouched<T>(
	repo: string | Pick<RepoHandle, "dir" | "gitDir">,
	fn: () => Promise<T> | T,
): Promise<T> {
	const gitDirs = await resolveMonitoredGitDirs(repo);
	const before = await snapshotGitState(gitDirs);

	let outcome:
		| { readonly ok: true; readonly value: T }
		| { readonly ok: false; readonly error: unknown };

	try {
		outcome = { ok: true, value: await fn() };
	} catch (error) {
		outcome = { ok: false, error };
	}

	const after = await snapshotGitState(gitDirs);
	const diffs = diffSnapshots(before, after);
	if (diffs.length > 0) {
		const message = `Expected repository git state (index, refs, objects) to remain byte-for-byte unchanged, but detected mutations:\n${diffs.join("\n")}`;
		throw outcome.ok
			? new Error(message)
			: new Error(message, { cause: outcome.error });
	}

	if (!outcome.ok) {
		throw outcome.error;
	}
	return outcome.value;
}

/**
 * Byte-level fingerprint of a single filesystem entry under `.git`.
 */
type EntryFingerprint =
	| { readonly kind: "dir" }
	| { readonly kind: "symlink"; readonly target: string }
	| {
			readonly kind: "file";
			readonly byteLength: number;
			readonly sha256: string;
	  };

/**
 * Executes `git` during test repository construction with isolated user/system git config.
 */
async function runSetupGit(
	args: readonly string[],
	cwd: string,
	env?: NodeJS.ProcessEnv,
): Promise<string> {
	const effectiveEnv: NodeJS.ProcessEnv = {
		...process.env,
		...env,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_OPTIONAL_LOCKS: "0",
	};
	const { stdout } = await execFileAsync("git", [...args], {
		cwd,
		env: effectiveEnv,
		encoding: "utf8",
	});
	return stdout;
}

/**
 * Applies a map of working-tree writes and `null` deletions relative to `repoDir`.
 */
async function applyWorkingTreeFiles(
	repoDir: string,
	files: Readonly<Record<string, string | Buffer | null>>,
): Promise<void> {
	for (const [relPath, content] of Object.entries(files)) {
		if (content === null) {
			await rm(path.join(repoDir, relPath), { force: true });
		} else {
			await writeRepoFile(repoDir, relPath, content);
		}
	}
}

/**
 * Writes a single file inside `repoDir`, creating intermediate directories as needed.
 */
async function writeRepoFile(
	repoDir: string,
	relPath: string,
	content: string | Buffer,
): Promise<void> {
	const target = path.join(repoDir, relPath);
	await mkdir(path.dirname(target), { recursive: true });
	await writeFile(target, content);
}

/**
 * Resolves the worktree git directory and optional shared common directory for snapshotting.
 */
async function resolveMonitoredGitDirs(
	repo: string | Pick<RepoHandle, "dir" | "gitDir">,
): Promise<{ readonly gitDir: string; readonly commonDir: string }> {
	const gitDir =
		typeof repo === "string"
			? await resolveGitDirFromRepoPath(repo)
			: await realpath(repo.gitDir);

	const commonDirPointer = path.join(gitDir, "commondir");
	try {
		const rawPointer = (await readFile(commonDirPointer, "utf8")).trim();
		const commonDir = await realpath(path.resolve(gitDir, rawPointer));
		return { gitDir, commonDir };
	} catch {
		return { gitDir, commonDir: gitDir };
	}
}

/**
 * Resolves `.git` inside a repository root (supporting both `.git` directories and worktree gitdir files).
 */
async function resolveGitDirFromRepoPath(repoPath: string): Promise<string> {
	const dotGitPath = path.join(repoPath, ".git");
	const dotGitStat = await stat(dotGitPath);
	if (dotGitStat.isDirectory()) {
		return realpath(dotGitPath);
	}
	const content = (await readFile(dotGitPath, "utf8")).trim();
	if (content.startsWith(GITDIR_POINTER_PREFIX)) {
		const target = content.slice(GITDIR_POINTER_PREFIX.length).trim();
		return realpath(path.resolve(repoPath, target));
	}
	throw new Error(`Unsupported .git entry at "${dotGitPath}".`);
}

/**
 * Captures byte-level fingerprints for `index`, `index.lock`, `HEAD`, `packed-refs`, `refs`, and `objects`.
 */
async function snapshotGitState(dirs: {
	readonly gitDir: string;
	readonly commonDir: string;
}): Promise<Map<string, EntryFingerprint>> {
	const snapshot = new Map<string, EntryFingerprint>();
	const targets: Array<{ readonly key: string; readonly fullPath: string }> = [
		{ key: "gitDir/index", fullPath: path.join(dirs.gitDir, "index") },
		{
			key: "gitDir/index.lock",
			fullPath: path.join(dirs.gitDir, "index.lock"),
		},
		{ key: "gitDir/HEAD", fullPath: path.join(dirs.gitDir, "HEAD") },
		{
			key: "gitDir/packed-refs",
			fullPath: path.join(dirs.gitDir, "packed-refs"),
		},
		{ key: "gitDir/refs", fullPath: path.join(dirs.gitDir, "refs") },
		{ key: "gitDir/objects", fullPath: path.join(dirs.gitDir, "objects") },
	];

	if (dirs.commonDir !== dirs.gitDir) {
		targets.push(
			{
				key: "commonDir/packed-refs",
				fullPath: path.join(dirs.commonDir, "packed-refs"),
			},
			{ key: "commonDir/refs", fullPath: path.join(dirs.commonDir, "refs") },
			{
				key: "commonDir/objects",
				fullPath: path.join(dirs.commonDir, "objects"),
			},
		);
	}

	for (const target of targets) {
		await collectPathFingerprint(target.key, target.fullPath, snapshot);
	}
	return snapshot;
}

/**
 * Recursively records a file, symlink, or directory fingerprint if `fullPath` exists.
 */
async function collectPathFingerprint(
	key: string,
	fullPath: string,
	out: Map<string, EntryFingerprint>,
): Promise<void> {
	let stats: Awaited<ReturnType<typeof lstat>>;
	try {
		stats = await lstat(fullPath);
	} catch (error) {
		if (isEnoentError(error)) {
			return;
		}
		throw error;
	}

	if (stats.isSymbolicLink()) {
		const target = await readlink(fullPath);
		out.set(key, { kind: "symlink", target });
		return;
	}

	if (stats.isDirectory()) {
		out.set(key, { kind: "dir" });
		const entries = await readdir(fullPath);
		entries.sort();
		for (const entry of entries) {
			await collectPathFingerprint(
				`${key}/${entry}`,
				path.join(fullPath, entry),
				out,
			);
		}
		return;
	}

	const bytes = await readFile(fullPath);
	const sha256 = createHash("sha256").update(bytes).digest("hex");
	out.set(key, { kind: "file", byteLength: bytes.length, sha256 });
}

/**
 * Compares two `.git` snapshots and returns human-readable descriptions of any differences.
 */
function diffSnapshots(
	before: ReadonlyMap<string, EntryFingerprint>,
	after: ReadonlyMap<string, EntryFingerprint>,
): string[] {
	const keys = new Set([...before.keys(), ...after.keys()]);
	const sortedKeys = [...keys].sort();
	const diffs: string[] = [];

	for (const key of sortedKeys) {
		const prev = before.get(key);
		const next = after.get(key);
		if (prev === undefined) {
			if (next !== undefined) {
				diffs.push(`  added: ${key} (${formatFingerprint(next)})`);
			}
			continue;
		}
		if (next === undefined) {
			diffs.push(`  removed: ${key} (${formatFingerprint(prev)})`);
			continue;
		}
		if (!fingerprintsEqual(prev, next)) {
			diffs.push(
				`  modified: ${key} (before=${formatFingerprint(prev)}, after=${formatFingerprint(next)})`,
			);
		}
	}

	return diffs;
}

/**
 * Checks whether two `EntryFingerprint` values are identical.
 */
function fingerprintsEqual(
	left: EntryFingerprint,
	right: EntryFingerprint,
): boolean {
	if (left.kind !== right.kind) {
		return false;
	}
	if (left.kind === "dir") {
		return true;
	}
	if (left.kind === "symlink" && right.kind === "symlink") {
		return left.target === right.target;
	}
	if (left.kind === "file" && right.kind === "file") {
		return left.byteLength === right.byteLength && left.sha256 === right.sha256;
	}
	return false;
}

/**
 * Formats an `EntryFingerprint` for error reporting.
 */
function formatFingerprint(entry: EntryFingerprint): string {
	if (entry.kind === "dir") {
		return "dir";
	}
	if (entry.kind === "symlink") {
		return `symlink -> ${entry.target}`;
	}
	return `file ${entry.byteLength}B sha256=${entry.sha256}`;
}

/**
 * Checks whether an error is a filesystem `ENOENT`.
 */
function isEnoentError(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		(error as { readonly code?: unknown }).code === "ENOENT"
	);
}
