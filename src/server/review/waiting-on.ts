import type { Role } from "../../shared/index.js";
import type { ReviewThread } from "./model.js";

/**
 * Determines which participant role a Thread is currently waiting on (ST5).
 *
 * Precondition: `thread.comments` is ordered chronologically from oldest to newest
 * by effective submission order for submitted Comments.
 *
 * @param thread - Thread projection with `status` and chronologically ordered `comments`.
 * @returns `"author"` if the Thread is `"open"` and its latest submitted Comment is from a Reviewer;
 *   `"reviewer"` if the Thread is `"open"` and its latest submitted Comment is from an Author;
 *   `null` if the Thread is `"resolved"` or has no submitted Comment yet.
 */
export function waitingOn(
	thread: Pick<ReviewThread, "status" | "comments">,
): Role | null {
	// Resolved Threads never wait on either participant.
	if (thread.status === "resolved") {
		return null;
	}

	// Scan backwards to find the latest submitted Comment without allocating a filtered array.
	for (let i = thread.comments.length - 1; i >= 0; i--) {
		const comment = thread.comments[i];
		if (comment !== undefined && comment.state === "submitted") {
			return comment.role === "reviewer" ? "author" : "reviewer";
		}
	}

	// A never-submitted Thread (only Draft Comments or none) is invisible to the Author and waits on no one.
	return null;
}
