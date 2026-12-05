import type {
	CommentState,
	PendingStatusChange,
	Role,
	ThreadStatus,
} from "../../shared/index.js";

/**
 * Minimal projection of a Comment needed by the pure review rules.
 */
export type ReviewComment = {
	/** Unique identifier of the Comment. */
	readonly id: string;
	/** Participant role (`"reviewer"` or `"author"`) that authored the Comment. */
	readonly role: Role;
	/** Visibility state (`"draft"` or `"submitted"`). */
	readonly state: CommentState;
};

/**
 * Minimal projection of a Thread needed by the pure review rules.
 *
 * Precondition: `comments` MUST be ordered chronologically from oldest to newest
 * (matching effective submission order for submitted Comments).
 */
export type ReviewThread = {
	/** Workspace-wide numeric sequence identifier of the Thread. */
	readonly id: number;
	/** Current persisted status (`"open"` or `"resolved"`). */
	readonly status: ThreadStatus;
	/** Reviewer's drafted status transition (`"resolve"` or `"reopen"`), or `null` if none. */
	readonly pendingStatus: PendingStatusChange | null;
	/**
	 * Comments in this Thread ordered chronologically from oldest to newest
	 * by effective submission order for submitted Comments.
	 */
	readonly comments: readonly ReviewComment[];
};

/**
 * Minimal projection of a Review needed by the pure review rules.
 *
 * Whether the Review has ever been Submitted is derived from `threads` (whether
 * any Thread has at least one `"submitted"` Comment) rather than stored separately,
 * making inconsistent `hasSubmitted` states unrepresentable.
 */
export type ReviewState = {
	/** Epoch millisecond timestamp when the Review was completed, or `null` while active. */
	readonly completedAt: number | null;
	/** All Threads belonging to this Review. */
	readonly threads: readonly ReviewThread[];
};

/**
 * Reports whether a Thread contains at least one submitted Comment.
 *
 * Internal helper shared by modules inside `src/server/review/`; not re-exported
 * from the public review barrel.
 *
 * @param thread - Thread projection containing its `comments` array.
 * @returns `true` if at least one Comment has `state === "submitted"`, otherwise `false`.
 */
export function hasSubmittedComment(
	thread: Pick<ReviewThread, "comments">,
): boolean {
	return thread.comments.some((comment) => comment.state === "submitted");
}

/**
 * Maps a status change action (`"resolve"` or `"reopen"`) to its resulting ThreadStatus.
 *
 * Internal helper shared by modules inside `src/server/review/`; not re-exported
 * from the public review barrel.
 *
 * @param change - Requested transition (`"resolve"` or `"reopen"`).
 * @returns `"resolved"` for `"resolve"`, or `"open"` for `"reopen"`.
 */
export function targetStatusForChange(
	change: PendingStatusChange,
): ThreadStatus {
	return change === "resolve" ? "resolved" : "open";
}
