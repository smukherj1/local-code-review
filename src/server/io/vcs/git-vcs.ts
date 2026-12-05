import { chmod, copyFile, mkdir, rm, stat, utimes } from "node:fs/promises";
import path from "node:path";
import {
	type FileContent,
	type FileDiff,
	type FileReviewability,
	MAX_FILE_BYTES,
	MAX_FILE_LINES,
	MAX_UNTRACKED,
	type Sha,
} from "../../../shared/index.js";
import { parseGitDiff } from "./diff-parser.js";
import { buildWorkspaceGitEnv, runGit } from "./git-exec.js";
import {
	classifyPathCollapsedReason,
	countNullSeparatedEntries,
	countTextLines,
	inspectCatFileBatchBlobs,
	isZeroSha,
	parseCatFileBatchSizes,
	parseNumstatBinaryPaths,
	parseRawDiffZ,
	type RawDiffEntry,
} from "./reviewability.js";
import {
	type DiffSnapshot,
	type ReadFileOptions,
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

/** Maximum number of pathspecs passed to a single `git diff` invocation when filtering collapsed files. */
const DIFF_PATHSPEC_CHUNK_SIZE = 200;

/** Common `git diff` arguments ensuring deterministic, uncolored unified patches with rename detection. */
const BASE_DIFF_ARGS = [
	"diff",
	"-M",
	"--no-color",
	"--no-ext-diff",
	"--no-textconv",
	"--src-prefix=a/",
	"--dst-prefix=b/",
	"--no-relative",
] as const;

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
		diffFile: (base, snapshot, filePath, oldPath) =>
			diffSingleFile(workspace, gitEnv, base, snapshot, filePath, oldPath),
		readFile: (treeish, filePath, options) =>
			readBlobFromTree(workspace, gitEnv, treeish, filePath, options),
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

	// Guard against runaway untracked trees (e.g. missing `.gitignore`) before staging blobs (D4).
	const untrackedCount = await countUntrackedFiles(workspace, gitEnv);
	if (untrackedCount > MAX_UNTRACKED) {
		return {
			base,
			snapshot: "",
			diff: { kind: "ok", files: [] },
			renames: new Map(),
			conflicts,
			untrackedOverflow: true,
		};
	}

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
			untrackedOverflow: false,
		};
	}

	const files = await computeClassifiedDiffFiles(
		workspace,
		gitEnv,
		base,
		snapshot,
	);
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
		untrackedOverflow: false,
	};
}

/**
 * Counts untracked, non-ignored files in the working tree before `git add -A` (D4).
 */
async function countUntrackedFiles(
	workspace: Workspace,
	gitEnv: NodeJS.ProcessEnv,
): Promise<number> {
	const result = await runGit(
		["ls-files", "--others", "--exclude-standard", "-z"],
		{
			cwd: workspace.path,
			env: gitEnv,
		},
	);
	if (result.exitCode !== 0) {
		const stderr = result.stderr.toString("utf8").trim();
		throw new VcsError(
			"git-failed",
			`git ls-files --others failed in "${workspace.path}" (exit ${result.exitCode})${stderr ? `: ${stderr}` : ""}.`,
		);
	}
	return countNullSeparatedEntries(result.stdout);
}

/**
 * Computes `FileDiff` entries between `base` and `snapshot`, classifying binary, lockfile,
 * generated, and large files before generating unified hunks only for reviewable `"ok"` files (D4).
 */
async function computeClassifiedDiffFiles(
	workspace: Workspace,
	gitEnv: NodeJS.ProcessEnv,
	base: Sha,
	snapshot: Sha,
): Promise<FileDiff[]> {
	const [rawResult, numstatResult] = await Promise.all([
		runGit(["diff", "-M", "--raw", "--no-abbrev", "-z", base, snapshot], {
			cwd: workspace.path,
			env: gitEnv,
		}),
		runGit(["diff", "-M", "--numstat", "-z", base, snapshot], {
			cwd: workspace.path,
			env: gitEnv,
		}),
	]);
	if (rawResult.exitCode !== 0) {
		const stderr = rawResult.stderr.toString("utf8").trim();
		throw new VcsError(
			"git-failed",
			`git diff --raw ${base} ${snapshot} failed in "${workspace.path}" (exit ${rawResult.exitCode})${stderr ? `: ${stderr}` : ""}.`,
		);
	}
	if (numstatResult.exitCode !== 0) {
		const stderr = numstatResult.stderr.toString("utf8").trim();
		throw new VcsError(
			"git-failed",
			`git diff --numstat ${base} ${snapshot} failed in "${workspace.path}" (exit ${numstatResult.exitCode})${stderr ? `: ${stderr}` : ""}.`,
		);
	}

	const rawEntries = parseRawDiffZ(rawResult.stdout);
	if (rawEntries.length === 0) {
		return [];
	}

	const numstatBinaryPaths = parseNumstatBinaryPaths(numstatResult.stdout);
	const reviewabilityMap = await classifyRawEntries(
		workspace,
		gitEnv,
		rawEntries,
		numstatBinaryPaths,
	);

	const okEntries = rawEntries.filter(
		(entry) => reviewabilityMap.get(entry.path)?.kind === "ok",
	);
	const parsedByPath = await fetchPatchesForOkEntries(
		workspace,
		gitEnv,
		base,
		snapshot,
		okEntries,
		okEntries.length === rawEntries.length,
	);

	return rawEntries.map((entry) => {
		const reviewable = reviewabilityMap.get(entry.path) ?? { kind: "ok" };
		if (reviewable.kind !== "ok") {
			return buildCollapsedOrBinaryFileDiff(entry, reviewable);
		}
		const parsed = parsedByPath.get(entry.path);
		if (parsed !== undefined) {
			return { ...parsed, reviewable };
		}
		return buildCollapsedOrBinaryFileDiff(entry, reviewable);
	});
}

/**
 * Classifies each `RawDiffEntry` as `"ok"`, `"binary"`, or `"collapsed"` (`lockfile`, `generated`,
 * or `large`) using numstat, path patterns, batch size checks, and strict UTF-8 / line-count checks.
 */
async function classifyRawEntries(
	workspace: Workspace,
	gitEnv: NodeJS.ProcessEnv,
	rawEntries: readonly RawDiffEntry[],
	numstatBinaryPaths: ReadonlySet<string>,
): Promise<Map<string, FileReviewability>> {
	const results = new Map<string, FileReviewability>();
	const sizeCheckCandidates: RawDiffEntry[] = [];

	for (const entry of rawEntries) {
		if (entry.status === "submodule" || entry.status === "symlink") {
			results.set(entry.path, { kind: "ok" });
			continue;
		}
		if (numstatBinaryPaths.has(entry.path)) {
			results.set(entry.path, { kind: "binary" });
			continue;
		}
		const pathReason = classifyPathCollapsedReason(entry.path);
		if (pathReason !== null) {
			results.set(entry.path, { kind: "collapsed", reason: pathReason });
			continue;
		}
		sizeCheckCandidates.push(entry);
	}

	if (sizeCheckCandidates.length === 0) {
		return results;
	}

	const blobSizes = await batchCheckBlobSizes(
		workspace,
		gitEnv,
		collectUniqueBlobShas(sizeCheckCandidates),
	);

	const contentCheckCandidates: RawDiffEntry[] = [];
	for (const entry of sizeCheckCandidates) {
		const oldSize = isZeroSha(entry.oldSha)
			? 0
			: (blobSizes.get(entry.oldSha) ?? 0);
		const newSize = isZeroSha(entry.newSha)
			? 0
			: (blobSizes.get(entry.newSha) ?? 0);
		if (oldSize > MAX_FILE_BYTES || newSize > MAX_FILE_BYTES) {
			results.set(entry.path, { kind: "collapsed", reason: "large" });
		} else {
			contentCheckCandidates.push(entry);
		}
	}

	if (contentCheckCandidates.length === 0) {
		return results;
	}

	const blobInspections = await batchInspectBlobs(
		workspace,
		gitEnv,
		collectUniqueBlobShas(contentCheckCandidates),
	);

	for (const entry of contentCheckCandidates) {
		const oldInfo = isZeroSha(entry.oldSha)
			? undefined
			: blobInspections.get(entry.oldSha);
		const newInfo = isZeroSha(entry.newSha)
			? undefined
			: blobInspections.get(entry.newSha);
		if (oldInfo?.binary === true || newInfo?.binary === true) {
			results.set(entry.path, { kind: "binary" });
		} else if (
			(oldInfo?.lineCount ?? 0) > MAX_FILE_LINES ||
			(newInfo?.lineCount ?? 0) > MAX_FILE_LINES
		) {
			results.set(entry.path, { kind: "collapsed", reason: "large" });
		} else {
			results.set(entry.path, { kind: "ok" });
		}
	}

	return results;
}

/**
 * Collects unique non-zero blob SHAs referenced by `entries`.
 */
function collectUniqueBlobShas(entries: readonly RawDiffEntry[]): Sha[] {
	const shas = new Set<Sha>();
	for (const entry of entries) {
		if (!isZeroSha(entry.oldSha)) {
			shas.add(entry.oldSha);
		}
		if (!isZeroSha(entry.newSha)) {
			shas.add(entry.newSha);
		}
	}
	return [...shas];
}

/**
 * Queries blob byte sizes for `shas` in one `git cat-file --batch-check` call.
 */
async function batchCheckBlobSizes(
	workspace: Workspace,
	gitEnv: NodeJS.ProcessEnv,
	shas: readonly Sha[],
): Promise<Map<Sha, number>> {
	if (shas.length === 0) {
		return new Map();
	}
	const result = await runGit(
		["cat-file", "--batch-check=%(objectname) %(objectsize)"],
		{
			cwd: workspace.path,
			env: gitEnv,
			stdin: `${shas.join("\n")}\n`,
		},
	);
	if (result.exitCode !== 0) {
		const stderr = result.stderr.toString("utf8").trim();
		throw new VcsError(
			"git-failed",
			`git cat-file --batch-check failed in "${workspace.path}" (exit ${result.exitCode})${stderr ? `: ${stderr}` : ""}.`,
		);
	}
	return parseCatFileBatchSizes(result.stdout);
}

/**
 * Reads all candidate blobs (each already <= `MAX_FILE_BYTES`) in one `git cat-file --batch`
 * call to detect invalid UTF-8 sequences and line counts exceeding `MAX_FILE_LINES`.
 */
async function batchInspectBlobs(
	workspace: Workspace,
	gitEnv: NodeJS.ProcessEnv,
	shas: readonly Sha[],
): Promise<Map<Sha, { readonly binary: boolean; readonly lineCount: number }>> {
	if (shas.length === 0) {
		return new Map();
	}
	const result = await runGit(["cat-file", "--batch"], {
		cwd: workspace.path,
		env: gitEnv,
		stdin: `${shas.join("\n")}\n`,
	});
	if (result.exitCode !== 0) {
		const stderr = result.stderr.toString("utf8").trim();
		throw new VcsError(
			"git-failed",
			`git cat-file --batch failed in "${workspace.path}" (exit ${result.exitCode})${stderr ? `: ${stderr}` : ""}.`,
		);
	}
	return inspectCatFileBatchBlobs(result.stdout);
}

/**
 * Runs unified `git diff` only for reviewable `"ok"` entries, chunking pathspecs when needed.
 */
async function fetchPatchesForOkEntries(
	workspace: Workspace,
	gitEnv: NodeJS.ProcessEnv,
	base: Sha,
	snapshot: Sha,
	okEntries: readonly RawDiffEntry[],
	includeAllFiles: boolean,
): Promise<Map<string, FileDiff>> {
	const byPath = new Map<string, FileDiff>();
	if (okEntries.length === 0) {
		return byPath;
	}

	if (includeAllFiles) {
		const parsed = await runUnifiedDiff(workspace, gitEnv, base, snapshot);
		for (const file of parsed) {
			byPath.set(file.path, file);
		}
		return byPath;
	}

	let chunk: string[] = [];
	const flushChunk = async (): Promise<void> => {
		if (chunk.length === 0) {
			return;
		}
		const parsed = await runUnifiedDiff(
			workspace,
			gitEnv,
			base,
			snapshot,
			chunk,
		);
		for (const file of parsed) {
			byPath.set(file.path, file);
		}
		chunk = [];
	};

	for (const entry of okEntries) {
		const needed = entry.oldPath !== undefined ? 2 : 1;
		if (chunk.length + needed > DIFF_PATHSPEC_CHUNK_SIZE) {
			await flushChunk();
		}
		if (entry.oldPath !== undefined) {
			chunk.push(`:(literal)${entry.oldPath}`);
		}
		chunk.push(`:(literal)${entry.path}`);
	}
	await flushChunk();

	return byPath;
}

/**
 * Executes `git diff -M` with optional literal pathspecs and parses the unified patch output.
 */
async function runUnifiedDiff(
	workspace: Workspace,
	gitEnv: NodeJS.ProcessEnv,
	base: Sha,
	snapshot: Sha,
	pathspecs?: readonly string[],
): Promise<FileDiff[]> {
	const args = [...BASE_DIFF_ARGS, base, snapshot];
	if (pathspecs !== undefined && pathspecs.length > 0) {
		args.push("--", ...pathspecs);
	}
	const result = await runGit(args, {
		cwd: workspace.path,
		env: gitEnv,
	});
	if (result.exitCode !== 0) {
		const stderr = result.stderr.toString("utf8").trim();
		throw new VcsError(
			"git-failed",
			`git diff ${base} ${snapshot} failed in "${workspace.path}" (exit ${result.exitCode})${stderr ? `: ${stderr}` : ""}.`,
		);
	}
	return parseGitDiff(result.stdout.toString("utf8"));
}

/**
 * Builds a hunk-free `FileDiff` from `--raw` metadata for binary or collapsed files.
 */
function buildCollapsedOrBinaryFileDiff(
	entry: RawDiffEntry,
	reviewable: FileReviewability,
): FileDiff {
	if (entry.status === "renamed" && entry.oldPath !== undefined) {
		return {
			path: entry.path,
			oldPath: entry.oldPath,
			status: "renamed",
			reviewable,
			hunks: [],
		};
	}
	return {
		path: entry.path,
		status: entry.status,
		reviewable,
		hunks: [],
	};
}

/**
 * Computes unified diff hunks for a single changed file between `base` and `snapshot` ("Load anyway").
 */
async function diffSingleFile(
	workspace: Workspace,
	gitEnv: NodeJS.ProcessEnv,
	base: Sha,
	snapshot: Sha,
	filePath: string,
	oldPath?: string,
): Promise<FileDiff | null> {
	if (
		!isValidTreeish(base) ||
		!isValidTreeish(snapshot) ||
		!isValidRepoRelativePath(filePath)
	) {
		return null;
	}
	if (oldPath !== undefined && !isValidRepoRelativePath(oldPath)) {
		return null;
	}

	const pathspecs =
		oldPath !== undefined && oldPath !== filePath
			? [`:(literal)${oldPath}`, `:(literal)${filePath}`]
			: [`:(literal)${filePath}`];
	const parsed = await runUnifiedDiff(
		workspace,
		gitEnv,
		base,
		snapshot,
		pathspecs,
	);
	const match = parsed.find((file) => file.path === filePath);
	if (match === undefined) {
		return null;
	}
	if (match.reviewable.kind === "binary") {
		return match;
	}
	if (match.status === "submodule") {
		return match;
	}

	// Verify UTF-8 validity even for >1 MiB files skipped by the initial batch inspection.
	const baseSidePath = match.oldPath ?? match.path;
	const [workContent, baseContent] = await Promise.all([
		match.status === "deleted"
			? Promise.resolve<FileContent>({ kind: "missing" })
			: readBlobFromTree(workspace, gitEnv, snapshot, match.path, {
					force: true,
				}),
		match.status === "added"
			? Promise.resolve<FileContent>({ kind: "missing" })
			: readBlobFromTree(workspace, gitEnv, base, baseSidePath, {
					force: true,
				}),
	]);
	if (workContent.kind === "binary" || baseContent.kind === "binary") {
		return {
			...match,
			reviewable: { kind: "binary" },
			hunks: [],
		};
	}
	return { ...match, reviewable: { kind: "ok" } };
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
 * Reads a blob from `treeish:filePath` via `git cat-file`, classifying missing paths, binary blobs,
 * and large files exceeding `MAX_FILE_BYTES` or `MAX_FILE_LINES` unless `options?.force` is set.
 */
async function readBlobFromTree(
	workspace: Workspace,
	gitEnv: NodeJS.ProcessEnv,
	treeish: Sha,
	filePath: string,
	options?: ReadFileOptions,
): Promise<FileContent> {
	if (!isValidTreeish(treeish) || !isValidRepoRelativePath(filePath)) {
		return { kind: "missing" };
	}

	const force = options?.force === true;
	const spec = `${treeish}:${filePath}`;
	if (!force) {
		const sizeResult = await runGit(["cat-file", "-s", spec], {
			cwd: workspace.path,
			env: gitEnv,
		});
		if (sizeResult.exitCode !== 0) {
			const stderr = sizeResult.stderr.toString("utf8").trim();
			if (isMissingBlobStderr(stderr)) {
				return { kind: "missing" };
			}
			throw new VcsError(
				"git-failed",
				`git cat-file -s "${spec}" failed in "${workspace.path}" (exit ${sizeResult.exitCode})${stderr ? `: ${stderr}` : ""}.`,
			);
		}
		const sizeBytes = Number(sizeResult.stdout.toString("utf8").trim());
		if (Number.isFinite(sizeBytes) && sizeBytes > MAX_FILE_BYTES) {
			return { kind: "too-large" };
		}
	}

	const result = await runGit(["cat-file", "blob", spec], {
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
			`git cat-file blob "${spec}" failed in "${workspace.path}" (exit ${result.exitCode})${stderr ? `: ${stderr}` : ""}.`,
		);
	}

	if (result.stdout.includes(0)) {
		return { kind: "binary" };
	}

	try {
		const text = UTF8_STRICT_DECODER.decode(result.stdout);
		if (!force && countTextLines(text) > MAX_FILE_LINES) {
			return { kind: "too-large" };
		}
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
