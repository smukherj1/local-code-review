import type {
	DiffResult,
	FileContent,
	FileDiff,
	Sha,
} from "../../../shared/index.js";

/**
 * Machine-readable failure codes reported by the VCS adapter.
 * - `"not-a-repo"`: Current working directory is outside a git repository worktree.
 * - `"git-too-old"`: Installed `git` binary is older than the minimum supported version (2.30).
 * - `"git-missing"`: No `git` binary was found on `PATH`.
 * - `"git-failed"`: A git subprocess failed unexpectedly or returned malformed output.
 * - `"io-failed"`: A local filesystem operation (reading, copying, or creating directories) failed.
 */
export type VcsErrorCode =
	| "not-a-repo"
	| "git-too-old"
	| "git-missing"
	| "git-failed"
	| "io-failed";

/**
 * Structured error thrown by VCS operations with a closed `VcsErrorCode`.
 */
export class VcsError extends Error {
	/** Machine-readable classification of the VCS failure. */
	readonly code: VcsErrorCode;

	/**
	 * Constructs a `VcsError` with a code, context message, and optional underlying cause.
	 *
	 * @param code - Structured error code classifying the failure.
	 * @param message - Human-readable description of what was attempted and why it failed.
	 * @param options - Optional standard error options (such as `{ cause }`).
	 */
	constructor(code: VcsErrorCode, message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "VcsError";
		this.code = code;
	}
}

/**
 * Canonical filesystem paths resolved for a single git worktree Workspace (W1).
 */
export type Workspace = {
	/** Symlink-resolved absolute path of the worktree top-level directory. */
	readonly path: string;
	/** Symlink-resolved absolute path of the worktree's git directory (`--git-dir`). */
	readonly gitDir: string;
	/** Symlink-resolved absolute path of the shared repository git directory (`--git-common-dir`). */
	readonly commonDir: string;
	/** Absolute path of the worktree's real index file (`--git-path index`); may not exist before the first commit. */
	readonly indexPath: string;
	/** Symlink-resolved absolute path of the repository's real objects directory (`--git-path objects`). */
	readonly objectsDir: string;
};

/**
 * Frozen working-tree snapshot and diff computed against a Base tree/commit (D1, D4, D5, D6, DS5, ADR 0006).
 */
export type DiffSnapshot = {
	/** Base commit SHA (or empty tree SHA in a repo with no commits) used for the diff. */
	readonly base: Sha;
	/** Immutable git tree SHA representing the working tree at the moment of the sync (empty on overflow). */
	readonly snapshot: Sha;
	/** Diff outcome (`"ok"` with changed files, or `"base-missing"` when Base was pruned). */
	readonly diff: DiffResult;
	/** Rename map from Base path to current working-tree path detected during this sync. */
	readonly renames: ReadonlyMap<string, string>;
	/** Sorted workspace-relative paths with unmerged index entries (`git ls-files -u -z`). */
	readonly conflicts: readonly string[];
	/** `true` when untracked non-ignored files exceed `MAX_UNTRACKED` and sync stopped before staging (D4). */
	readonly untrackedOverflow: boolean;
};

/**
 * Options controlling `Vcs.readFile()` size/line limit enforcement.
 */
export type ReadFileOptions = {
	/** When `true`, bypasses `MAX_FILE_BYTES` and `MAX_FILE_LINES` limits (D4). */
	readonly force?: boolean;
};

/**
 * Read-only version control port for diffing, snapshot reads, and file listing (C1, §5.3).
 */
export interface Vcs {
	/**
	 * Returns the current `HEAD` commit SHA, or the empty tree SHA in a repository with no commits.
	 *
	 * @returns Commit or empty-tree SHA suitable as a Review Base.
	 * @throws {VcsError} If querying `HEAD` or hashing the empty tree fails.
	 */
	currentBase(): Promise<Sha>;

	/**
	 * Checks whether `base` resolves to an existing tree object in the repository (`<base>^{tree}`).
	 * Used to verify a browser-supplied Base SHA before pinning a new Review (R2, DS5).
	 *
	 * @param base - Commit or empty-tree SHA to verify.
	 * @returns `true` if `base` resolves to a valid tree, `false` if missing or invalid.
	 * @throws {VcsError} If spawning `git` fails unexpectedly.
	 */
	baseExists(base: Sha): Promise<boolean>;

	/**
	 * Captures an immutable snapshot tree of the working tree (staged, unstaged, and untracked
	 * non-ignored changes) into lcr's private object store and diffs `base` against it (ADR 0005).
	 *
	 * @param base - Base commit or empty-tree SHA to diff against.
	 * @returns Snapshot tree id, parsed file diffs, and Base-to-current rename map.
	 * @throws {VcsError} If staging into the scratch index, writing the tree, or diffing fails.
	 */
	sync(base: Sha): Promise<DiffSnapshot>;

	/**
	 * Computes the full unified diff hunks for a single changed file between `base` and `snapshot`,
	 * used by "Load anyway" on collapsed files (D4, D6).
	 *
	 * @param base - Base commit or empty-tree SHA.
	 * @param snapshot - Frozen snapshot tree SHA returned by `sync()`.
	 * @param filePath - Current workspace-relative path of the file.
	 * @param oldPath - Optional Base-side path when the file was renamed.
	 * @returns The `FileDiff` with hunks populated (or `binary` if non-UTF-8), or `null` if not in diff.
	 * @throws {VcsError} If invoking git fails unexpectedly.
	 */
	diffFile(
		base: Sha,
		snapshot: Sha,
		filePath: string,
		oldPath?: string,
	): Promise<FileDiff | null>;

	/**
	 * Reads a file blob at `filePath` from `treeish` without ever touching the working tree on disk.
	 *
	 * @param treeish - Commit, tree, or snapshot SHA to read from.
	 * @param filePath - Workspace-relative repository path.
	 * @param options - Optional flags (pass `{ force: true }` to bypass large-file limits).
	 * @returns `"text"`, `"binary"`, `"too-large"`, or `"missing"` content variant.
	 * @throws {VcsError} If invoking git fails unexpectedly.
	 */
	readFile(
		treeish: Sha,
		filePath: string,
		options?: ReadFileOptions,
	): Promise<FileContent>;

	/**
	 * Lists every file path present in the given `snapshot` tree (tracked plus untracked non-ignored).
	 *
	 * @param snapshot - Snapshot tree SHA returned by `sync()`.
	 * @returns Sorted workspace-relative file paths present in `snapshot`.
	 * @throws {VcsError} If listing the snapshot tree fails.
	 */
	listFiles(snapshot: Sha): Promise<string[]>;

	/**
	 * Lists workspace-relative paths of git-ignored directories (without trailing slashes)
	 * so the file watcher can skip descending into them (DESIGN §5.5).
	 *
	 * @returns Workspace-relative ignored directory paths (for example `["node_modules", "build"]`).
	 * @throws {VcsError} If invoking `git ls-files` fails unexpectedly.
	 */
	ignoredDirs(): Promise<string[]>;
}
