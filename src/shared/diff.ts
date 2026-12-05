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
 */
export type FileDiffStatus = "added" | "deleted" | "modified" | "renamed";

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
	/** Parsed unified diff hunks (empty for pure renames, mode-only changes, empty files, or binary files). */
	readonly hunks: readonly Hunk[];
};

/**
 * Content read for a path inside a specific Base or snapshot tree.
 * - `"text"`: Valid UTF-8 text without NUL bytes.
 * - `"binary"`: Blob contains NUL bytes or invalid UTF-8 sequences.
 * - `"missing"`: Path does not exist as a blob in the requested tree (or is invalid).
 */
export type FileContent =
	| { readonly kind: "text"; readonly text: string }
	| { readonly kind: "binary" }
	| { readonly kind: "missing" };
