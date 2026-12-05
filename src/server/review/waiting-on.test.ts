import { describe, expect, it } from "vitest";
import { waitingOn } from "./waiting-on.js";

describe("waitingOn [unit]", () => {
	it("returns reviewer after an Author submitted Comment and author after a Reviewer submitted Comment", () => {
		// Setup: two Open Threads, one ending in a submitted Author Comment and one in a submitted Reviewer Comment.
		// Expect: waitingOn returns the opposite role of the latest submitted Comment.
		const waitingOnReviewer = waitingOn({
			status: "open",
			comments: [
				{ id: "c1", role: "reviewer", state: "submitted" },
				{ id: "c2", role: "author", state: "submitted" },
			],
		});
		const waitingOnAuthor = waitingOn({
			status: "open",
			comments: [
				{ id: "c1", role: "reviewer", state: "submitted" },
				{ id: "c2", role: "author", state: "submitted" },
				{ id: "c3", role: "reviewer", state: "submitted" },
			],
		});

		expect(waitingOnReviewer).toBe("reviewer");
		expect(waitingOnAuthor).toBe("author");
	});

	it("ignores later Draft replies when determining waiting-on (ST5)", () => {
		// Setup: Open Threads whose latest submitted Comment is followed by a Reviewer Draft reply.
		// Expect: the Draft reply is ignored and waitingOn reflects only the latest submitted Comment.
		const authorLatestWithDraft = waitingOn({
			status: "open",
			comments: [
				{ id: "c1", role: "reviewer", state: "submitted" },
				{ id: "c2", role: "author", state: "submitted" },
				{ id: "c3", role: "reviewer", state: "draft" },
			],
		});
		const reviewerLatestWithDraft = waitingOn({
			status: "open",
			comments: [
				{ id: "c1", role: "reviewer", state: "submitted" },
				{ id: "c2", role: "reviewer", state: "draft" },
			],
		});

		expect(authorLatestWithDraft).toBe("reviewer");
		expect(reviewerLatestWithDraft).toBe("author");
	});

	it("keeps waiting on the Reviewer after a reopen with no new Comment", () => {
		// Setup: an Open Thread (reopened without a new Comment) whose latest submitted Comment is from the Author.
		// Expect: waitingOn still returns "reviewer" because status changes never count toward waiting-on (ST5).
		const result = waitingOn({
			status: "open",
			comments: [
				{ id: "c1", role: "reviewer", state: "submitted" },
				{ id: "c2", role: "author", state: "submitted" },
			],
		});

		expect(result).toBe("reviewer");
	});

	it("returns null for a Resolved Thread even when submitted Comments exist", () => {
		// Setup: a Resolved Thread containing submitted Comments from both roles and a Draft reply.
		// Expect: waitingOn returns null because Resolved Threads wait on no one.
		const result = waitingOn({
			status: "resolved",
			comments: [
				{ id: "c1", role: "reviewer", state: "submitted" },
				{ id: "c2", role: "author", state: "submitted" },
				{ id: "c3", role: "reviewer", state: "draft" },
			],
		});

		expect(result).toBeNull();
	});

	it("returns null for a never-submitted Thread", () => {
		// Setup: Open Threads with only Draft Comments or no Comments at all.
		// Expect: waitingOn returns null in both cases.
		const draftOnly = waitingOn({
			status: "open",
			comments: [{ id: "c1", role: "reviewer", state: "draft" }],
		});
		const noComments = waitingOn({
			status: "open",
			comments: [],
		});

		expect(draftOnly).toBeNull();
		expect(noComments).toBeNull();
	});
});
