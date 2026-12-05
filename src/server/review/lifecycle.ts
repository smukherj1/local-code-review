import {
	hasSubmittedComment,
	type ReviewComment,
	type ReviewState,
	type ReviewThread,
} from "./model.js";

/**
 * Action required when deleting a Draft Comment (R2).
 * - `"delete-comment"`: Delete only the specified Draft Comment while keeping its Thread.
 * - `"delete-thread"`: Delete the entire never-submitted Draft Thread while keeping the Review.
 * - `"discard-review"`: Delete the Thread and discard the never-submitted Review (unpinning Base).
 */
export type DraftDeletionPlan =
	| "delete-comment"
	| "delete-thread"
	| "discard-review";

/**
 * Error code thrown by `planDraftDeletion`.
 * - `"not-found"`: No Comment with the requested id exists in the Review.
 * - `"invalid-state"`: The target Comment has already been submitted and cannot be deleted.
 */
export type DraftDeletionErrorCode = "not-found" | "invalid-state";

/**
 * Structured error thrown when a Draft deletion violates Review rules.
 */
export class DraftDeletionError extends Error {
	/** Machine-readable failure reason (`"not-found"` or `"invalid-state"`). */
	readonly code: DraftDeletionErrorCode;

	/**
	 * Constructs a `DraftDeletionError` with a structured code and context message.
	 *
	 * @param code - Error code identifying the violated rule.
	 * @param message - Human-readable description of the failure.
	 */
	constructor(code: DraftDeletionErrorCode, message: string) {
		super(message);
		this.name = "DraftDeletionError";
		this.code = code;
	}
}

/**
 * Summary of remaining work shown to the Reviewer before completing a Review (R3).
 */
export type CompletionPlan = {
	/** Ids of all Threads currently in `"open"` status (including Draft Threads). */
	readonly openThreadIds: readonly number[];
	/**
	 * Total number of unsubmitted Drafts in the Review, counting both Draft Comments
	 * and Threads with a `pendingStatus` change (S1).
	 */
	readonly draftCount: number;
};

/**
 * Determines whether deleting a Draft Comment deletes only the Comment, deletes its Thread,
 * or discards the entire Review (R2).
 *
 * Precondition: Each Thread's `comments` array is ordered chronologically from oldest
 * to newest so index `0` is the Thread's opening Comment.
 *
 * @param review - Active Review threads projection.
 * @param commentId - Identifier of the Draft Comment to delete.
 * @returns `"delete-comment"`, `"delete-thread"`, or `"discard-review"`.
 * @throws {DraftDeletionError} With code `"not-found"` if `commentId` is absent from `review`,
 *   or `"invalid-state"` if the Comment has already been submitted.
 */
export function planDraftDeletion(
	review: Pick<ReviewState, "threads">,
	commentId: string,
): DraftDeletionPlan {
	const located = findComment(review.threads, commentId);
	if (located === null) {
		throw new DraftDeletionError(
			"not-found",
			`Cannot plan deletion for Comment "${commentId}": comment not found in Review.`,
		);
	}

	const { thread, comment } = located;
	if (comment.state !== "draft") {
		throw new DraftDeletionError(
			"invalid-state",
			`Cannot delete Comment "${commentId}": submitted Comments cannot be deleted.`,
		);
	}

	// Only deleting the opening Comment of a never-submitted Thread removes the Thread itself.
	if (hasSubmittedComment(thread) || thread.comments[0]?.id !== commentId) {
		return "delete-comment";
	}

	// Discarding the Review happens only when it has never been Submitted and no other Thread exists (R2).
	const reviewHasSubmission = review.threads.some(hasSubmittedComment);
	if (!reviewHasSubmission && review.threads.length === 1) {
		return "discard-review";
	}

	return "delete-thread";
}

/**
 * Computes the Open Thread ids and unsubmitted Draft count checked before Review completion (R3).
 *
 * Completing a Review never submits Drafts, so Open Threads include unsubmitted Draft Threads
 * and Open Threads with a pending `"resolve"`. Draft count includes both Draft Comments and
 * pending status changes (S1).
 *
 * @param review - Active Review threads projection.
 * @returns `{ openThreadIds, draftCount }` for confirmation prompts and completion guards.
 */
export function planCompletion(
	review: Pick<ReviewState, "threads">,
): CompletionPlan {
	const openThreadIds: number[] = [];
	let draftCount = 0;

	for (const thread of review.threads) {
		if (thread.status === "open") {
			openThreadIds.push(thread.id);
		}
		if (thread.pendingStatus !== null) {
			draftCount += 1;
		}
		for (const comment of thread.comments) {
			if (comment.state === "draft") {
				draftCount += 1;
			}
		}
	}

	return { openThreadIds, draftCount };
}

/**
 * Locates a Comment and its parent Thread within `threads`, or returns `null`.
 */
function findComment(
	threads: readonly ReviewThread[],
	commentId: string,
): { readonly thread: ReviewThread; readonly comment: ReviewComment } | null {
	for (const thread of threads) {
		for (const comment of thread.comments) {
			if (comment.id === commentId) {
				return { thread, comment };
			}
		}
	}
	return null;
}
