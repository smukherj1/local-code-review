import type { PendingStatusChange } from "../../shared/index.js";
import {
	hasSubmittedComment,
	type ReviewState,
	type ReviewThread,
	targetStatusForChange,
} from "./model.js";

/**
 * Status transition that applies when a Submission runs and the Thread is not already
 * in the target state (ST2, ST4).
 */
export type AppliedStatusChange =
	| {
			/** Id of the Thread being resolved. */
			readonly threadId: number;
			/** Requested transition kind. */
			readonly change: "resolve";
			/** Resulting ThreadStatus after applying this transition. */
			readonly nextStatus: "resolved";
			/** Role recorded as the resolver. */
			readonly resolvedByRole: "reviewer";
			/** Submission timestamp (epoch ms) recorded as `resolvedAt`. */
			readonly resolvedAt: number;
	  }
	| {
			/** Id of the Thread being reopened. */
			readonly threadId: number;
			/** Requested transition kind. */
			readonly change: "reopen";
			/** Resulting ThreadStatus after applying this transition. */
			readonly nextStatus: "open";
			/** Submission timestamp (epoch ms) recorded as `reopenedAt`. */
			readonly reopenedAt: number;
	  };

/**
 * Pending status change skipped during Submission because the Thread had already
 * reached the target state (for example, the Author resolved first) (ST4).
 */
export type SkippedStatusChange = {
	/** Id of the Thread whose pending status change was skipped. */
	readonly threadId: number;
	/** The drafted status change that was cleared without overwriting existing state. */
	readonly change: PendingStatusChange;
};

/**
 * Resolved Thread reopened automatically because the Reviewer submitted a Comment on it
 * without a pending `"resolve"` (ST3).
 */
export type ReopenedByComment = {
	/** Id of the Resolved Thread that reopens on Submission. */
	readonly threadId: number;
	/** Submission timestamp (epoch ms) recorded as `reopenedAt`. */
	readonly reopenedAt: number;
};

/**
 * Complete atomic plan of changes to apply in one Store transaction for Submit (S3, ST2–ST4).
 */
export type SubmissionPlan = {
	/** Ids of all Draft Comments across the Review to mark as `"submitted"`. */
	readonly commentIdsToSubmit: readonly string[];
	/** Pending status changes that change the Thread's status on Submit. */
	readonly appliedStatusChanges: readonly AppliedStatusChange[];
	/** Pending status changes that were already satisfied and therefore skipped. */
	readonly skippedStatusChanges: readonly SkippedStatusChange[];
	/** Resolved Threads reopened because a Reviewer Comment landed without a pending resolve. */
	readonly reopenedByComment: readonly ReopenedByComment[];
};

/**
 * Machine-readable reason why a Reviewer cannot draft a pending status change on a Thread.
 * - `"thread-not-submitted"`: Never-submitted Draft Threads cannot hold a pending resolve or reopen.
 * - `"already-in-state"`: The Thread's current status already equals the requested target state.
 */
export type PendingStatusInvalidReason =
	| "thread-not-submitted"
	| "already-in-state";

/**
 * Validation result for `checkPendingStatus`.
 */
export type PendingStatusCheck =
	| {
			/** Indicates the pending status change may be saved as a Draft. */
			readonly kind: "ok";
	  }
	| {
			/** Indicates the pending status change is rejected for the Thread's current state. */
			readonly kind: "invalid-state";
			/** Structured rejection reason. */
			readonly reason: PendingStatusInvalidReason;
			/** Human-readable explanation suitable for API error messages. */
			readonly message: string;
	  };

/**
 * Result of deciding whether an Author's immediate resolve or reopen changes Thread status (ST2).
 */
export type AuthorStatusPlan = {
	/** `true` if the Thread status transitions; `false` if it already held the target state. */
	readonly changed: boolean;
};

/**
 * Computes the Submission plan for all Reviewer Drafts in the active Review (S3, ST2–ST4).
 *
 * Pure function with no side effects; the caller executes the returned plan inside a single
 * Store transaction and clears all processed `pendingStatus` fields.
 *
 * @param review - Active Review threads projection.
 * @param now - Submission timestamp (epoch ms) recorded on applied resolves and reopens.
 * @returns A `SubmissionPlan` listing Draft Comments to submit, status changes to apply or skip,
 *   and Resolved Threads reopened by a Reviewer Comment.
 */
export function planSubmission(
	review: Pick<ReviewState, "threads">,
	now: number,
): SubmissionPlan {
	const commentIdsToSubmit: string[] = [];
	const appliedStatusChanges: AppliedStatusChange[] = [];
	const skippedStatusChanges: SkippedStatusChange[] = [];
	const reopenedByComment: ReopenedByComment[] = [];

	for (const thread of review.threads) {
		let hasReviewerDraftComment = false;
		for (const comment of thread.comments) {
			if (comment.state === "draft") {
				commentIdsToSubmit.push(comment.id);
				if (comment.role === "reviewer") {
					hasReviewerDraftComment = true;
				}
			}
		}

		planThreadStatusOnSubmit(
			thread,
			now,
			hasReviewerDraftComment,
			appliedStatusChanges,
			skippedStatusChanges,
			reopenedByComment,
		);
	}

	return {
		commentIdsToSubmit,
		appliedStatusChanges,
		skippedStatusChanges,
		reopenedByComment,
	};
}

/**
 * Validates whether a Reviewer may draft a pending status change (`"resolve"` or `"reopen"`)
 * on a Thread (ST2).
 *
 * Rejects never-submitted Draft Threads and changes whose target status already holds.
 *
 * @param thread - Target Thread projection containing `status` and `comments`.
 * @param change - Requested status change (`"resolve"` or `"reopen"`).
 * @returns `{ kind: "ok" }` when valid, or `{ kind: "invalid-state", reason, message }` otherwise.
 */
export function checkPendingStatus(
	thread: Pick<ReviewThread, "status" | "comments">,
	change: PendingStatusChange,
): PendingStatusCheck {
	// A never-submitted Thread only exists as a Reviewer Draft and cannot carry a pending status change.
	if (!hasSubmittedComment(thread)) {
		return {
			kind: "invalid-state",
			reason: "thread-not-submitted",
			message:
				"Cannot set a pending status change on a Thread that has not been submitted yet.",
		};
	}

	const targetStatus = targetStatusForChange(change);
	if (thread.status === targetStatus) {
		return {
			kind: "invalid-state",
			reason: "already-in-state",
			message: `Thread is already ${targetStatus}.`,
		};
	}

	return { kind: "ok" };
}

/**
 * Determines whether an Author's immediate resolve or reopen changes the Thread's status (ST2).
 *
 * Unlike Reviewer pending changes, an Author resolve/reopen that targets the current state
 * succeeds idempotently with `changed: false`.
 *
 * @param thread - Target Thread projection containing its current `status`.
 * @param change - Requested immediate status change (`"resolve"` or `"reopen"`).
 * @returns `{ changed: true }` if status transitions, or `{ changed: false }` if already in target state.
 */
export function planAuthorStatus(
	thread: Pick<ReviewThread, "status">,
	change: PendingStatusChange,
): AuthorStatusPlan {
	return { changed: thread.status !== targetStatusForChange(change) };
}

/**
 * Appends status transitions for one Thread during Submission planning.
 */
function planThreadStatusOnSubmit(
	thread: ReviewThread,
	now: number,
	hasReviewerDraftComment: boolean,
	appliedStatusChanges: AppliedStatusChange[],
	skippedStatusChanges: SkippedStatusChange[],
	reopenedByComment: ReopenedByComment[],
): void {
	if (thread.pendingStatus === null) {
		// ST3: A Reviewer Comment submitted onto a Resolved Thread reopens it when no pending resolve exists.
		if (thread.status === "resolved" && hasReviewerDraftComment) {
			reopenedByComment.push({ threadId: thread.id, reopenedAt: now });
		}
		return;
	}

	// ST4: Skip pending status changes whose target state already holds (e.g., Author resolved first)
	// so the original resolver and timestamp are preserved. When a Draft reply accompanies a pending
	// resolve, the resolve wins over ST3 comment-reopen, so the Thread stays Resolved.
	if (thread.status === targetStatusForChange(thread.pendingStatus)) {
		skippedStatusChanges.push({
			threadId: thread.id,
			change: thread.pendingStatus,
		});
		return;
	}

	if (thread.pendingStatus === "resolve") {
		appliedStatusChanges.push({
			threadId: thread.id,
			change: "resolve",
			nextStatus: "resolved",
			resolvedByRole: "reviewer",
			resolvedAt: now,
		});
		return;
	}

	appliedStatusChanges.push({
		threadId: thread.id,
		change: "reopen",
		nextStatus: "open",
		reopenedAt: now,
	});
}
