import { chmod, copyFile, mkdir, rm, stat, utimes } from "node:fs/promises";
import path from "node:path";
import type { FileContent, Sha } from "../../../shared/index.js";
import { parseGitDiff } from "./diff-parser.js";
import { buildWorkspaceGitEnv, runGit } from "./git-exec.js";
import {
	type DiffSnapshot,
	type Vcs,
	VcsError,
	type Workspace,
} from "./types.js";

/** POSIX permissions (`0700`) enforced on lcr's per-Workspace data directories (DS4). */
const DATA_DIR_MODE = 0o700;

/** Subdirectory under `dataDir` storing per-sync working-tree snapshot objects (ADR 0005). */
const OBJECTS_DIR_NAME = "objects";

/** Filename of the private scratch index inside `dataDir` (ADR 0005). */
const SCRATCH_INDEX_NAME = "scratch-index";

/** Filename of git's lock file for the private scratch index. */
const SCRATCH_INDEX_LOCK_NAME = "scratch-index.lock";

/** Strict UTF-8 decoder used to distinguish valid UTF-8 text blobs from binary blobs (D4). */
const UTF8_STRICT_DECODER = new TextDecoder("utf-8", {
	fatal: true,
	ignoreBOM: true,
});

/** Characters disallowed in git treeish identifiers passed to `git cat-file` / `git ls-tree`. */
const INVALID_TREEISH_PATTERN = /[\s\0:]/;

/**
 * Creates a git-backed `Vcs` adapter for `workspace` using `dataDir` for private scratch index
 * and snapshot object storage (C1, ADR 0005, ADR 0006).
 *
 * Precondition: `workspace` was produced by `resolveWorkspace()` for an existing git repository.
 * Side effects: Creates `dataDir` (`0700`), wipes any leftover `<dataDir>/objects` and scratch
 * index files from previous server runs while preserving `lcr.db` and metadata files, and creates
 * a fresh `<dataDir>/objects` (`0700`).
 *
 * @param workspace - Canonical Workspace paths for the target repository.
 * @param dataDir - Per-Workspace data directory path (from `workspaceDataDir()`).
 * @param env - Optional source environment variables; defaults to `process.env`.
 * @returns An initialized `Vcs` instance whose git calls never modify the real repo.
 * @throws {VcsError} With `"io-failed"` if preparing `dataDir` or `<dataDir>/objects` fails.
 */
export async function createGitVcs(
	workspace: Workspace,
	dataDir: string,
	env: NodeJS.ProcessEnv = process.env,
): Promise<Vcs> {
	const privateObjectsDir = path.join(dataDir, OBJECTS_DIR_NAME);
	const scratchIndexPath = path.join(dataDir, SCRATCH_INDEX_NAME);
	const scratchIndexLockPath = path.join(dataDir, SCRATCH_INDEX_LOCK_NAME);

	await prepareVcsDataDir(
		dataDir,
		privateObjectsDir,
		scratchIndexPath,
		scratchIndexLockPath,
	);

	const gitEnv = buildWorkspaceGitEnv(
		workspace,
		scratchIndexPath,
		privateObjectsDir,
		env,
	);

	return {
		currentBase: () => resolveCurrentBase(workspace, gitEnv),
		baseExists: (base) => checkBaseTreeExists(workspace, gitEnv, base),
		sync: (base) =>
			syncWorkspaceSnapshot(
				workspace,
				scratchIndexPath,
				scratchIndexLockPath,
				gitEnv,
				base,
			),
		readFile: (treeish, filePath) =>
			readBlobFromTree(workspace, gitEnv, treeish, filePath),
		listFiles: (snapshot) => listTreeFiles(workspace, gitEnv, snapshot),
		ignoredDirs: () => listIgnoredDirs(workspace, gitEnv),
	};
}

/**
 * Initializes `dataDir`, resets `<dataDir>/objects` cleanly, and clears any stale scratch index.
 */
async function prepareVcsDataDir(
	dataDir: string,
	privateObjectsDir: string,
	scratchIndexPath: string,
	scratchIndexLockPath: string,
): Promise<void> {
	try {
		await mkdir(dataDir, { recursive: true, mode: DATA_DIR_MODE });
		await chmod(dataDir, DATA_DIR_MODE);
		await rm(privateObjectsDir, { recursive: true, force: true });
		await mkdir(privateObjectsDir, { recursive: true, mode: DATA_DIR_MODE });
		await chmod(privateObjectsDir, DATA_DIR_MODE);
		await rm(scratchIndexPath, { force: true });
		await rm(scratchIndexLockPath, { force: true });
	} catch (error) {
		throw new VcsError(
			"io-failed",
			`Failed to prepare VCS object directory under "${dataDir}".`,
			{ cause: error },
		);
	}
}

/**
 * Returns `HEAD` commit SHA, or the repo's empty tree SHA when `HEAD` is on an unborn branch.
 */
async function resolveCurrentBase(
	workspace: Workspace,
	gitEnv: NodeJS.ProcessEnv,
): Promise<Sha> {
	const headResult = await runGit(
		["rev-parse", "--verify", "--quiet", "HEAD"],
		{
			cwd: workspace.path,
			env: gitEnv,
		},
	);
	if (headResult.exitCode === 0) {
		const sha = headResult.stdout.toString("utf8").trim();
		if (sha.length === 0) {
			throw new VcsError(
				"git-failed",
				`git rev-parse HEAD returned empty output in "${workspace.path}".`,
			);
		}
		return sha;
	}

	// Verify unborn HEAD before falling back to the empty tree hash (handles SHA-1 and SHA-256).
	const symRefResult = await runGit(["symbolic-ref", "--quiet", "HEAD"], {
		cwd: workspace.path,
		env: gitEnv,
	});
	if (symRefResult.exitCode !== 0) {
		const stderr = headResult.stderr.toString("utf8").trim();
		throw new VcsError(
			"git-failed",
			`Failed to resolve HEAD in "${workspace.path}"${stderr ? `: ${stderr}` : ""}.`,
		);
	}

	const emptyTreeResult = await runGit(
		["hash-object", "-t", "tree", "--stdin"],
		{
			cwd: workspace.path,
			env: gitEnv,
			stdin: "",
		},
	);
	if (emptyTreeResult.exitCode !== 0) {
		const stderr = emptyTreeResult.stderr.toString("utf8").trim();
		throw new VcsError(
			"git-failed",
			`Failed to compute empty tree SHA in "${workspace.path}"${stderr ? `: ${stderr}` : ""}.`,
		);
	}
	const emptyTreeSha = emptyTreeResult.stdout.toString("utf8").trim();
	if (emptyTreeSha.length === 0) {
		throw new VcsError(
			"git-failed",
			`git hash-object returned an empty SHA in "${workspace.path}".`,
		);
	}
	return emptyTreeSha;
}

/**
 * Checks whether `base` resolves to an existing tree object (`<base>^{tree}`).
 */
async function checkBaseTreeExists(
	workspace: Workspace,
	gitEnv: NodeJS.ProcessEnv,
	base: Sha,
): Promise<boolean> {
	if (!isValidTreeish(base)) {
		return false;
	}
	const result = await runGit(["cat-file", "-e", `${base}^{tree}`], {
		cwd: workspace.path,
		env: gitEnv,
	});
	return result.exitCode === 0;
}

/**
 * Captures a fresh snapshot tree in the private object store and diffs `base` against it.
 */
async function syncWorkspaceSnapshot(
	workspace: Workspace,
	scratchIndexPath: string,
	scratchIndexLockPath: string,
	gitEnv: NodeJS.ProcessEnv,
	base: Sha,
): Promise<DiffSnapshot> {
	if (!isValidTreeish(base)) {
		throw new VcsError("git-failed", `Invalid Base SHA "${base}" for sync.`);
	}

	await resetScratchIndex(
		workspace.indexPath,
		scratchIndexPath,
		scratchIndexLockPath,
	);

	// Read unmerged conflict paths from the copied index before `git add -A` resolves stages to 0 (D5).
	const conflicts = await listUnmergedConflicts(workspace, gitEnv);

	const addResult = await runGit(["add", "-A"], {
		cwd: workspace.path,
		env: gitEnv,
	});
	if (addResult.exitCode !== 0) {
		const stderr = addResult.stderr.toString("utf8").trim();
		throw new VcsError(
			"git-failed",
			`git add -A into scratch index failed in "${workspace.path}" (exit ${addResult.exitCode})${stderr ? `: ${stderr}` : ""}.`,
		);
	}

	const writeTreeResult = await runGit(["write-tree"], {
		cwd: workspace.path,
		env: gitEnv,
	});
	if (writeTreeResult.exitCode !== 0) {
		const stderr = writeTreeResult.stderr.toString("utf8").trim();
		throw new VcsError(
			"git-failed",
			`git write-tree failed in "${workspace.path}" (exit ${writeTreeResult.exitCode})${stderr ? `: ${stderr}` : ""}.`,
		);
	}

	const snapshot = writeTreeResult.stdout.toString("utf8").trim();
	if (!isValidTreeish(snapshot)) {
		throw new VcsError(
			"git-failed",
			`git write-tree produced invalid snapshot SHA "${snapshot}" in "${workspace.path}".`,
		);
	}

	// Verify the pinned Base tree still exists before diffing (DS5); snapshot is still returned
	// so working-tree Threads can continue relocating while Base-side Threads become Outdated.
	const baseAvailable = await checkBaseTreeExists(workspace, gitEnv, base);
	if (!baseAvailable) {
		return {
			base,
			snapshot,
			diff: { kind: "base-missing" },
			renames: new Map(),
			conflicts,
		};
	}

	const diffResult = await runGit(
		[
			"diff",
			"-M",
			"-z",
			"--no-color",
			"--no-ext-diff",
			"--no-textconv",
			"--src-prefix=a/",
			"--dst-prefix=b/",
			"--no-relative",
			base,
			snapshot,
		],
		{
			cwd: workspace.path,
			env: gitEnv,
		},
	);
	if (diffResult.exitCode !== 0) {
		const stderr = diffResult.stderr.toString("utf8").trim();
		throw new VcsError(
			"git-failed",
			`git diff ${base} ${snapshot} failed in "${workspace.path}" (exit ${diffResult.exitCode})${stderr ? `: ${stderr}` : ""}.`,
		);
	}

	const files = parseGitDiff(diffResult.stdout.toString("utf8"));
	const renames = new Map<string, string>();
	for (const file of files) {
		if (file.status === "renamed" && file.oldPath !== undefined) {
			renames.set(file.oldPath, file.path);
		}
	}

	return {
		base,
		snapshot,
		diff: { kind: "ok", files },
		renames,
		conflicts,
	};
}

/**
 * Lists deduplicated, sorted workspace-relative paths that currently have unmerged index stages
 * via `git ls-files -u -z` against the scratch index (D5).
 */
async function listUnmergedConflicts(
	workspace: Workspace,
	gitEnv: NodeJS.ProcessEnv,
): Promise<string[]> {
	const result = await runGit(["ls-files", "-u", "-z"], {
		cwd: workspace.path,
		env: gitEnv,
	});
	if (result.exitCode !== 0) {
		const stderr = result.stderr.toString("utf8").trim();
		throw new VcsError(
			"git-failed",
			`git ls-files -u failed in "${workspace.path}" (exit ${result.exitCode})${stderr ? `: ${stderr}` : ""}.`,
		);
	}
	if (result.stdout.length === 0) {
		return [];
	}

	const paths = new Set<string>();
	const decoded = result.stdout.toString("utf8");
	for (const entry of decoded.split("\0")) {
		if (entry.length === 0) {
			continue;
		}
		// Each record is "<mode> <object> <stage>\t<path>".
		const tabIndex = entry.indexOf("\t");
		if (tabIndex !== -1) {
			const filePath = entry.slice(tabIndex + 1);
			if (filePath.length > 0) {
				paths.add(filePath);
			}
		}
	}
	return [...paths].sort();
}

/**
 * Copies the repo's real index to `scratchIndexPath`, starting empty if no real index exists yet.
 */
async function resetScratchIndex(
	realIndexPath: string,
	scratchIndexPath: string,
	scratchIndexLockPath: string,
): Promise<void> {
	try {
		await rm(scratchIndexPath, { force: true });
		await rm(scratchIndexLockPath, { force: true });
	} catch (error) {
		throw new VcsError(
			"io-failed",
			`Failed to clear previous scratch index at "${scratchIndexPath}".`,
			{ cause: error },
		);
	}

	try {
		const realStat = await stat(realIndexPath);
		await copyFile(realIndexPath, scratchIndexPath);
		// Preserve the real index's mtime so git's racy-git check still triggers for
		// same-size edits made within the same filesystem timestamp tick as the commit.
		await utimes(scratchIndexPath, realStat.atime, realStat.mtime);
	} catch (error) {
		if (isEnoentError(error)) {
			// An unborn repo with no staged files has no real index file yet; git starts empty.
			return;
		}
		throw new VcsError(
			"io-failed",
			`Failed to copy index "${realIndexPath}" to scratch index "${scratchIndexPath}".`,
			{ cause: error },
		);
	}
}

/**
 * Reads a blob from `treeish:filePath` via `git cat-file`, classifying missing paths and binary blobs.
 */
async function readBlobFromTree(
	workspace: Workspace,
	gitEnv: NodeJS.ProcessEnv,
	treeish: Sha,
	filePath: string,
): Promise<FileContent> {
	if (!isValidTreeish(treeish) || !isValidRepoRelativePath(filePath)) {
		return { kind: "missing" };
	}

	const result = await runGit(["cat-file", "blob", `${treeish}:${filePath}`], {
		cwd: workspace.path,
		env: gitEnv,
	});
	if (result.exitCode !== 0) {
		const stderr = result.stderr.toString("utf8").trim();
		if (isMissingBlobStderr(stderr)) {
			return { kind: "missing" };
		}
		throw new VcsError(
			"git-failed",
			`git cat-file blob "${treeish}:${filePath}" failed in "${workspace.path}" (exit ${result.exitCode})${stderr ? `: ${stderr}` : ""}.`,
		);
	}

	if (result.stdout.includes(0)) {
		return { kind: "binary" };
	}

	try {
		const text = UTF8_STRICT_DECODER.decode(result.stdout);
		return { kind: "text", text };
	} catch {
		return { kind: "binary" };
	}
}

/**
 * Lists all file paths stored inside the snapshot tree `snapshot`.
 */
async function listTreeFiles(
	workspace: Workspace,
	gitEnv: NodeJS.ProcessEnv,
	snapshot: Sha,
): Promise<string[]> {
	if (!isValidTreeish(snapshot)) {
		throw new VcsError(
			"git-failed",
			`Invalid snapshot SHA "${snapshot}" for listFiles.`,
		);
	}

	const result = await runGit(
		["ls-tree", "-r", "--name-only", "-z", snapshot],
		{
			cwd: workspace.path,
			env: gitEnv,
		},
	);
	if (result.exitCode !== 0) {
		const stderr = result.stderr.toString("utf8").trim();
		throw new VcsError(
			"git-failed",
			`git ls-tree "${snapshot}" failed in "${workspace.path}" (exit ${result.exitCode})${stderr ? `: ${stderr}` : ""}.`,
		);
	}

	if (result.stdout.length === 0) {
		return [];
	}

	const decoded = result.stdout.toString("utf8");
	const withoutTrailingNull = decoded.endsWith("\0")
		? decoded.slice(0, -1)
		: decoded;
	return withoutTrailingNull.length === 0
		? []
		: withoutTrailingNull.split("\0");
}

/**
 * Lists workspace-relative git-ignored directories without descending into them (DESIGN §5.5).
 * Reads the real index path with `GIT_OPTIONAL_LOCKS=0` so it never races with `sync()`'s
 * scratch index and never mutates the repository (C1).
 */
async function listIgnoredDirs(
	workspace: Workspace,
	gitEnv: NodeJS.ProcessEnv,
): Promise<string[]> {
	const result = await runGit(
		[
			"ls-files",
			"--others",
			"--ignored",
			"--exclude-standard",
			"--directory",
			"-z",
		],
		{
			cwd: workspace.path,
			env: { ...gitEnv, GIT_INDEX_FILE: workspace.indexPath },
		},
	);
	if (result.exitCode !== 0) {
		const stderr = result.stderr.toString("utf8").trim();
		throw new VcsError(
			"git-failed",
			`git ls-files --ignored failed in "${workspace.path}" (exit ${result.exitCode})${stderr ? `: ${stderr}` : ""}.`,
		);
	}

	if (result.stdout.length === 0) {
		return [];
	}

	const decoded = result.stdout.toString("utf8");
	const dirs: string[] = [];
	for (const entry of decoded.split("\0")) {
		if (entry.endsWith("/")) {
			dirs.push(entry.slice(0, -1));
		}
	}
	return dirs;
}

/**
 * Validates that a treeish/SHA string is non-empty and cannot be misinterpreted as a git option or path spec.
 */
function isValidTreeish(treeish: string): boolean {
	return (
		treeish.length > 0 &&
		!treeish.startsWith("-") &&
		!INVALID_TREEISH_PATTERN.test(treeish)
	);
}

/**
 * Validates that `filePath` is a clean workspace-relative path with no traversal or empty segments.
 */
function isValidRepoRelativePath(filePath: string): boolean {
	if (
		filePath.length === 0 ||
		filePath.includes("\0") ||
		filePath.startsWith("/") ||
		filePath.endsWith("/") ||
		path.isAbsolute(filePath)
	) {
		return false;
	}
	const segments = filePath.split("/");
	return segments.every(
		(segment) => segment.length > 0 && segment !== "." && segment !== "..",
	);
}

/**
 * Matches git `cat-file` stderr messages indicating a missing path, missing object, or non-blob entry.
 */
function isMissingBlobStderr(stderr: string): boolean {
	const normalized = stderr.toLowerCase();
	return (
		normalized.includes("does not exist in") ||
		normalized.includes("exists on disk, but not in") ||
		normalized.includes("bad file") ||
		normalized.includes("not a valid object name")
	);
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
