/**
 * Maximum file blob size in bytes (1 MiB) before a text file is collapsed by default (D4).
 */
export const MAX_FILE_BYTES = 1024 * 1024;

/**
 * Maximum line count before a text file is collapsed by default (D4).
 */
export const MAX_FILE_LINES = 20_000;

/**
 * Maximum number of untracked, non-ignored files allowed before a sync stops early (D4).
 */
export const MAX_UNTRACKED = 5_000;

/**
 * Built-in basenames of package-manager lockfiles collapsed by default (D4).
 */
export const LOCKFILE_NAMES: readonly string[] = [
	"package-lock.json",
	"npm-shrinkwrap.json",
	"yarn.lock",
	"pnpm-lock.yaml",
	"bun.lock",
	"bun.lockb",
	"Cargo.lock",
	"Gemfile.lock",
	"poetry.lock",
	"Pipfile.lock",
	"uv.lock",
	"composer.lock",
	"go.sum",
	"flake.lock",
	"Podfile.lock",
	"Package.resolved",
	"mix.lock",
	"pubspec.lock",
	"deno.lock",
];

/**
 * Built-in filename/path patterns recognised as generated artifacts and collapsed by default (D4).
 */
export const GENERATED_FILE_PATTERNS: readonly RegExp[] = [
	/\.min\.(?:[cm]?js|css)$/i,
	/\.(?:bundle|chunk)\.[cm]?js$/i,
	/\.(?:[cm]?js|css|d\.ts)\.map$/i,
	/\.pb\.(?:go|ts|js|cc|h|java|rb)$/i,
	/_pb2?\.py$/i,
	/_pb\.[cm]?[jt]s$/i,
	/\.generated\.[^/]+$/i,
	/\.gen\.(?:go|ts|js|rs|cs|java)$/i,
	/\.g\.dart$/i,
	/\.snap$/i,
];

/**
 * Reason a changed text file's hunks are collapsed by default in `GET ui/diff` (D4).
 * - `"large"`: File exceeds `MAX_FILE_BYTES` or `MAX_FILE_LINES`.
 * - `"generated"`: File path matches a built-in generated-file pattern.
 * - `"lockfile"`: File basename matches a built-in lockfile name.
 */
export type CollapsedReason = "large" | "generated" | "lockfile";

/**
 * Reviewability classification attached to each `FileDiff` entry (D4).
 * - `"ok"`: Normal reviewable text diff; hunks are included.
 * - `"binary"`: Binary or invalid UTF-8 file ("changed, not reviewable"); hunks are omitted.
 * - `"collapsed"`: Collapsed by default with `reason`; hunks are omitted until loaded on demand.
 */
export type FileReviewability =
	| { readonly kind: "ok" }
	| { readonly kind: "binary" }
	| { readonly kind: "collapsed"; readonly reason: CollapsedReason };

/**
 * Git object SHA (40 hex characters for SHA-1 or 64 hex characters for SHA-256).
 */
export type Sha = string;

/**
 * Change status reported for a file in a snapshot diff.
 * - `"added"`: File exists in the working-tree snapshot and not in Base.
 * - `"deleted"`: File exists in Base and not in the working-tree snapshot.
 * - `"modified"`: File content or mode changed between Base and snapshot.
 * - `"renamed"`: File was moved/renamed from `oldPath` in Base to `path` in snapshot.
 * - `"submodule"`: Submodule (gitlink, mode `160000`) pointer added, updated, or removed.
 * - `"symlink"`: Symbolic link (mode `120000`) added, removed, or retargeted.
 */
export type FileDiffStatus =
	| "added"
	| "deleted"
	| "modified"
	| "renamed"
	| "submodule"
	| "symlink";

/**
 * Gitlink commit pointer change metadata for a `"submodule"` `FileDiff` entry.
 */
export type SubmoduleChange = {
	/** Base submodule commit SHA, or `null` when the submodule was newly added. */
	readonly oldSha: Sha | null;
	/** Snapshot submodule commit SHA, or `null` when the submodule was deleted. */
	readonly newSha: Sha | null;
	/** Short human-readable summary such as `"Subproject a1b2c3d→e4f5a6b"`. */
	readonly summary: string;
};

/**
 * Outcome of diffing the working-tree snapshot against the pinned Base (DS5).
 * - `"ok"`: Base tree exists and `files` lists every changed path.
 * - `"base-missing"`: The pinned Base commit was pruned (e.g. by `git gc`), so no diff can be computed.
 */
export type DiffResult =
	| {
			/** Diff succeeded against an available Base tree. */
			readonly kind: "ok";
			/** Parsed file diffs between Base and snapshot. */
			readonly files: readonly FileDiff[];
	  }
	| {
			/** Pinned Base tree no longer exists in git. */
			readonly kind: "base-missing";
	  };

/**
 * Line-level change kind inside a unified diff hunk.
 * - `"context"`: Unchanged line present on both Base and working-tree sides.
 * - `"add"`: Line added on the working-tree side.
 * - `"del"`: Line deleted from the Base side.
 */
export type DiffLineKind = "context" | "add" | "del";

/**
 * Single line inside a unified diff hunk.
 *
 * Uses a discriminated union so `oldNo` and `newNo` are always present when defined by `kind`,
 * while still supporting direct optional property reads without narrowing.
 */
export type DiffLine =
	| {
			/** Unchanged context line present on both sides. */
			readonly kind: "context";
			/** 1-based line number in the Base file. */
			readonly oldNo: number;
			/** 1-based line number in the working-tree file. */
			readonly newNo: number;
			/** Line content without trailing newline. */
			readonly text: string;
			/** Present (`true`) when git reports `\ No newline at end of file` for this line. */
			readonly noNewline?: true;
	  }
	| {
			/** Added line present only on the working-tree side. */
			readonly kind: "add";
			/** Not applicable for added lines. */
			readonly oldNo?: undefined;
			/** 1-based line number in the working-tree file. */
			readonly newNo: number;
			/** Line content without trailing newline. */
			readonly text: string;
			/** Present (`true`) when git reports `\ No newline at end of file` for this line. */
			readonly noNewline?: true;
	  }
	| {
			/** Deleted line present only on the Base side. */
			readonly kind: "del";
			/** 1-based line number in the Base file. */
			readonly oldNo: number;
			/** Not applicable for deleted lines. */
			readonly newNo?: undefined;
			/** Line content without trailing newline. */
			readonly text: string;
			/** Present (`true`) when git reports `\ No newline at end of file` for this line. */
			readonly noNewline?: true;
	  };

/**
 * Contiguous unified diff hunk within a `FileDiff`.
 */
export type Hunk = {
	/** 1-based starting line number in the Base file (0 when adding to an empty file). */
	readonly oldStart: number;
	/** Number of Base-side lines covered by this hunk. */
	readonly oldLines: number;
	/** 1-based starting line number in the working-tree file (0 when deleting everything). */
	readonly newStart: number;
	/** Number of working-tree-side lines covered by this hunk. */
	readonly newLines: number;
	/** Optional section heading text following the closing `@@`, or `""` if none. */
	readonly header: string;
	/** Ordered context, add, and delete lines belonging to this hunk. */
	readonly lines: readonly DiffLine[];
};

/**
 * Parsed unified diff entry for one changed file between Base and snapshot.
 */
export type FileDiff = {
	/** Current workspace-relative path (or Base path for `"deleted"` files). */
	readonly path: string;
	/** Prior Base-side workspace-relative path; present only when `status === "renamed"`. */
	readonly oldPath?: string;
	/** High-level change classification for the file. */
	readonly status: FileDiffStatus;
	/** Reviewability classification deciding whether hunks are shown, collapsed, or binary (D4). */
	readonly reviewable: FileReviewability;
	/** Submodule pointer change details; present only when `status === "submodule"`. */
	readonly submodule?: SubmoduleChange;
	/** Parsed unified diff hunks (empty for pure renames, mode-only changes, empty, collapsed, or binary files). */
	readonly hunks: readonly Hunk[];
};

/**
 * Content read for a path inside a specific Base or snapshot tree.
 * - `"text"`: Valid UTF-8 text without NUL bytes.
 * - `"binary"`: Blob contains NUL bytes or invalid UTF-8 sequences.
 * - `"too-large"`: Blob exceeds `MAX_FILE_BYTES` or `MAX_FILE_LINES` and `force` was not set (D4).
 * - `"missing"`: Path does not exist as a blob in the requested tree (or is invalid).
 */
export type FileContent =
	| { readonly kind: "text"; readonly text: string }
	| { readonly kind: "binary" }
	| { readonly kind: "too-large" }
	| { readonly kind: "missing" };
