import type { TodoEmptyReason } from "../../shared/index.js";
import { hasSubmittedComment, type ReviewState } from "./model.js";
import { waitingOn } from "./waiting-on.js";

/**
 * Result of computing the Author's to-do list for a Workspace (P1, P2).
 * - `kind: "items"`: One or more Open Threads waiting on the Author, ordered as in `review.threads`.
 * - `kind: "empty"`: No actionable Threads for the Author, paired with the specific `TodoEmptyReason`.
 */
export type AuthorTodoResult =
	| {
			/** Indicates one or more Open Threads are waiting on the Author. */
			readonly kind: "items";
			/** Ids of the active Review's Open Threads waiting on the Author. */
			readonly threadIds: readonly number[];
	  }
	| {
			/** Indicates the Author's to-do list is currently empty. */
			readonly kind: "empty";
			/** Explanation for why no Threads are on the Author's to-do list. */
			readonly reason: TodoEmptyReason;
	  };

/**
 * Computes the Author's to-do list or empty reason for the current Review (P1, P2, R5).
 *
 * Precondition: Each Thread's `comments` array is ordered chronologically from oldest
 * to newest by effective submission order for submitted Comments.
 *
 * @param review - Active or Completed Review state, or `null` when no Review exists.
 * @returns `{ kind: "items", threadIds }` containing only Open submitted Threads waiting on
 *   the Author, or `{ kind: "empty", reason }` describing why the to-do list is empty.
 */
export function authorTodo(review: ReviewState | null): AuthorTodoResult {
	// Completed Reviews are read-only history; Authors never act on them (R5).
	if (review === null || review.completedAt !== null) {
		return { kind: "empty", reason: "no-active-review" };
	}

	const submittedThreads = review.threads.filter(hasSubmittedComment);
	// Draft-only Threads are invisible to Authors until the Reviewer Submits.
	if (submittedThreads.length === 0) {
		return { kind: "empty", reason: "nothing-submitted" };
	}

	const openSubmittedThreads = submittedThreads.filter(
		(thread) => thread.status === "open",
	);
	if (openSubmittedThreads.length === 0) {
		return { kind: "empty", reason: "all-resolved" };
	}

	const threadIds = openSubmittedThreads
		.filter((thread) => waitingOn(thread) === "author")
		.map((thread) => thread.id);
	if (threadIds.length === 0) {
		return { kind: "empty", reason: "all-waiting-on-reviewer" };
	}

	return { kind: "items", threadIds };
}

/**
 * Counts how many Open Threads in the active Review are waiting on the Reviewer (U4).
 *
 * Used to render the `(<n>) lcr` tab title badge. Draft replies and Resolved Threads
 * never contribute to this count (ST5).
 *
 * Precondition: Each Thread's `comments` array is ordered chronologically from oldest
 * to newest by effective submission order for submitted Comments.
 *
 * @param review - Active or Completed Review state, or `null` when no Review exists.
 * @returns Number of Open submitted Threads whose latest submitted Comment is from an Author,
 *   or `0` when no active Review exists.
 */
export function reviewerWaitingCount(review: ReviewState | null): number {
	if (review === null || review.completedAt !== null) {
		return 0;
	}

	let count = 0;
	for (const thread of review.threads) {
		if (waitingOn(thread) === "reviewer") {
			count += 1;
		}
	}
	return count;
}
