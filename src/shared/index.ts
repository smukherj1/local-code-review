/**
 * Package name constant shared across CLI and server components.
 */
export const PACKAGE_NAME = "lcr";

export type { Anchor, Relocation, Side } from "./anchor.js";
export { ANCHOR_CONTEXT_LINES } from "./anchor.js";
export type {
	DiffLine,
	DiffLineKind,
	FileContent,
	FileDiff,
	FileDiffStatus,
	Hunk,
	Sha,
} from "./diff.js";
export type {
	CommentState,
	PendingStatusChange,
	Role,
	ThreadKind,
	ThreadStatus,
	TodoEmptyReason,
} from "./review.js";
