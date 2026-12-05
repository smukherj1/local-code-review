import { describe, expect, it } from "vitest";
import type { ReviewState } from "./model.js";
import { authorTodo, reviewerWaitingCount } from "./todo.js";

describe("todo [unit]", () => {
	it("returns no-active-review when the Review is null or completed (R5)", () => {
		// Setup: null Review and a Completed Review that still has Open Threads waiting on the Author.
		// Expect: authorTodo returns "no-active-review" for both because completed Reviews are inactive.
		const completedReview: ReviewState = {
			completedAt: 1_700_000_000_000,
			threads: [
				{
					id: 1,
					status: "open",
					pendingStatus: null,
					comments: [{ id: "c1", role: "reviewer", state: "submitted" }],
				},
			],
		};

		expect(authorTodo(null)).toEqual({
			kind: "empty",
			reason: "no-active-review",
		});
		expect(authorTodo(completedReview)).toEqual({
			kind: "empty",
			reason: "no-active-review",
		});
	});

	it("returns nothing-submitted when an active Review has only Draft Threads or no Threads", () => {
		// Setup: active Reviews with zero Threads and with only an unsubmitted Draft Thread.
		// Expect: authorTodo returns "nothing-submitted" for both.
		const emptyThreads: ReviewState = {
			completedAt: null,
			threads: [],
		};
		const draftOnly: ReviewState = {
			completedAt: null,
			threads: [
				{
					id: 1,
					status: "open",
					pendingStatus: null,
					comments: [{ id: "c1", role: "reviewer", state: "draft" }],
				},
			],
		};

		expect(authorTodo(emptyThreads)).toEqual({
			kind: "empty",
			reason: "nothing-submitted",
		});
		expect(authorTodo(draftOnly)).toEqual({
			kind: "empty",
			reason: "nothing-submitted",
		});
	});

	it("returns all-resolved when every submitted Thread is Resolved", () => {
		// Setup: active Review where the only submitted Thread is Resolved (even with a pending reopen
		// and a separate unsubmitted Draft Thread).
		// Expect: authorTodo returns "all-resolved" because Drafts are invisible to the Author.
		const review: ReviewState = {
			completedAt: null,
			threads: [
				{
					id: 1,
					status: "resolved",
					pendingStatus: "reopen",
					comments: [{ id: "c1", role: "reviewer", state: "submitted" }],
				},
				{
					id: 2,
					status: "open",
					pendingStatus: null,
					comments: [{ id: "c2", role: "reviewer", state: "draft" }],
				},
			],
		};

		expect(authorTodo(review)).toEqual({
			kind: "empty",
			reason: "all-resolved",
		});
	});

	it("returns all-waiting-on-reviewer when every Open submitted Thread waits on the Reviewer", () => {
		// Setup: active Review with an Open submitted Thread whose latest submitted Comment is from the Author
		// (plus a Reviewer Draft reply and a Draft Thread), and a Resolved Thread.
		// Expect: authorTodo returns "all-waiting-on-reviewer".
		const review: ReviewState = {
			completedAt: null,
			threads: [
				{
					id: 1,
					status: "open",
					pendingStatus: null,
					comments: [
						{ id: "c1", role: "reviewer", state: "submitted" },
						{ id: "c2", role: "author", state: "submitted" },
						{ id: "c3", role: "reviewer", state: "draft" },
					],
				},
				{
					id: 2,
					status: "resolved",
					pendingStatus: null,
					comments: [{ id: "c4", role: "reviewer", state: "submitted" }],
				},
				{
					id: 3,
					status: "open",
					pendingStatus: null,
					comments: [{ id: "c5", role: "reviewer", state: "draft" }],
				},
			],
		};

		expect(authorTodo(review)).toEqual({
			kind: "empty",
			reason: "all-waiting-on-reviewer",
		});
	});

	it("lists only Open submitted Threads waiting on the Author when given a mixed Review", () => {
		// Setup: active Review containing:
		// - #1: Open, waiting on Author
		// - #2: Open, waiting on Author, with a Draft pending resolve (not yet submitted)
		// - #3: Open, waiting on Reviewer
		// - #4: Resolved (even though latest submitted Comment was Reviewer's)
		// - #5: Unsubmitted Draft Thread
		// Expect: authorTodo returns items [1, 2].
		const review: ReviewState = {
			completedAt: null,
			threads: [
				{
					id: 1,
					status: "open",
					pendingStatus: null,
					comments: [{ id: "c1", role: "reviewer", state: "submitted" }],
				},
				{
					id: 2,
					status: "open",
					pendingStatus: "resolve",
					comments: [
						{ id: "c2", role: "reviewer", state: "submitted" },
						{ id: "c3", role: "author", state: "submitted" },
						{ id: "c4", role: "reviewer", state: "submitted" },
					],
				},
				{
					id: 3,
					status: "open",
					pendingStatus: null,
					comments: [
						{ id: "c5", role: "reviewer", state: "submitted" },
						{ id: "c6", role: "author", state: "submitted" },
					],
				},
				{
					id: 4,
					status: "resolved",
					pendingStatus: null,
					comments: [{ id: "c7", role: "reviewer", state: "submitted" }],
				},
				{
					id: 5,
					status: "open",
					pendingStatus: null,
					comments: [{ id: "c8", role: "reviewer", state: "draft" }],
				},
			],
		};

		expect(authorTodo(review)).toEqual({
			kind: "items",
			threadIds: [1, 2],
		});
	});

	it("computes reviewerWaitingCount for null, completed, and mixed active Reviews (U4)", () => {
		// Setup: null Review, Completed Review, and an active Review with two Threads waiting on Reviewer
		// (one with a Reviewer Draft reply), one waiting on Author, one Resolved, and one Draft Thread.
		// Expect: 0 for null/completed, and 2 for the active Review (Draft replies do not reduce the count).
		const completedReview: ReviewState = {
			completedAt: 1_700_000_000_000,
			threads: [
				{
					id: 1,
					status: "open",
					pendingStatus: null,
					comments: [
						{ id: "c1", role: "reviewer", state: "submitted" },
						{ id: "c2", role: "author", state: "submitted" },
					],
				},
			],
		};
		const activeMixed: ReviewState = {
			completedAt: null,
			threads: [
				{
					id: 1,
					status: "open",
					pendingStatus: null,
					comments: [
						{ id: "c1", role: "reviewer", state: "submitted" },
						{ id: "c2", role: "author", state: "submitted" },
					],
				},
				{
					id: 2,
					status: "open",
					pendingStatus: null,
					comments: [
						{ id: "c3", role: "reviewer", state: "submitted" },
						{ id: "c4", role: "author", state: "submitted" },
						{ id: "c5", role: "reviewer", state: "draft" },
					],
				},
				{
					id: 3,
					status: "open",
					pendingStatus: null,
					comments: [{ id: "c6", role: "reviewer", state: "submitted" }],
				},
				{
					id: 4,
					status: "resolved",
					pendingStatus: null,
					comments: [
						{ id: "c7", role: "reviewer", state: "submitted" },
						{ id: "c8", role: "author", state: "submitted" },
					],
				},
				{
					id: 5,
					status: "open",
					pendingStatus: null,
					comments: [{ id: "c9", role: "reviewer", state: "draft" }],
				},
			],
		};

		expect(reviewerWaitingCount(null)).toBe(0);
		expect(reviewerWaitingCount(completedReview)).toBe(0);
		expect(reviewerWaitingCount(activeMixed)).toBe(2);
	});
});
