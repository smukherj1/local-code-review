/**
 * Number of surrounding context lines captured immediately before and after
 * an anchored line range when creating a Line Thread (T3).
 */
export const ANCHOR_CONTEXT_LINES = 3;

/**
 * Diff side to which a Line Thread is anchored.
 * - `"base"`: Pinned Base tree (deleted lines).
 * - `"work"`: Working tree (added, context, or unchanged lines).
 */
export type Side = "base" | "work";

/**
 * Stored anchor metadata and last known position of a Line Thread (T3–T5).
 */
export type Anchor = {
	/** Workspace-wide numeric sequence identifier of the Line Thread owning this anchor. */
	readonly threadId: number;
	/** Diff side (`"base"` or `"work"`) where the anchor was created. */
	readonly side: Side;
	/** Original workspace-relative file path when the Thread was created. */
	readonly path: string;
	/**
	 * File path in the pinned Base at Thread creation (resolved from git's rename map),
	 * or `null` if the file did not exist in Base (for example, a brand-new added file).
	 */
	readonly basePath: string | null;
	/** Original 1-based inclusive start line number at Thread creation. */
	readonly start: number;
	/** Original 1-based inclusive end line number at Thread creation. */
	readonly end: number;
	/** Exact anchored lines (`start..end`) captured at creation without line terminators. */
	readonly snapshot: readonly string[];
	/** Up to `ANCHOR_CONTEXT_LINES` lines immediately preceding the anchored range at creation. */
	readonly contextBefore: readonly string[];
	/** Up to `ANCHOR_CONTEXT_LINES` lines immediately following the anchored range at creation. */
	readonly contextAfter: readonly string[];
	/** Last known relocated workspace-relative file path (initialized to `path` at creation). */
	readonly curPath: string;
	/** Last known relocated 1-based inclusive start line number (initialized to `start`). */
	readonly curStart: number;
	/** Last known relocated 1-based inclusive end line number (initialized to `end`). */
	readonly curEnd: number;
};

/**
 * Output of relocating one Line Thread anchor against the current sync state (T4, T5).
 */
export type Relocation = {
	/** Workspace-wide numeric sequence identifier of the relocated Line Thread. */
	readonly threadId: number;
	/** Updated workspace-relative file path, or preserved `curPath` when Outdated. */
	readonly curPath: string;
	/** Updated 1-based inclusive start line, or preserved `curStart` when Outdated. */
	readonly curStart: number;
	/** Updated 1-based inclusive end line, or preserved `curEnd` when Outdated. */
	readonly curEnd: number;
	/** Whether the anchor could not be located or its pinned Base is unavailable. */
	readonly outdated: boolean;
};
