import { describe, expect, it } from "vitest";
import {
	DraftDeletionError,
	planCompletion,
	planDraftDeletion,
} from "./lifecycle.js";
import type { ReviewState } from "./model.js";

describe("lifecycle [unit]", () => {
	describe("planDraftDeletion", () => {
		it("returns delete-comment when deleting a Draft reply on a submitted Thread", () => {
			// Setup: submitted Thread with a submitted opening Comment and a Draft reply.
			// Expect: planDraftDeletion returns "delete-comment".
			const review: Pick<ReviewState, "threads"> = {
				threads: [
					{
						id: 1,
						status: "open",
						pendingStatus: null,
						comments: [
							{ id: "c1", role: "reviewer", state: "submitted" },
							{ id: "c2", role: "reviewer", state: "draft" },
						],
					},
				],
			};

			expect(planDraftDeletion(review, "c2")).toBe("delete-comment");
		});

		it("returns delete-comment when deleting a non-first Draft reply on a never-submitted Thread", () => {
			// Setup: never-submitted Draft Thread containing two Draft Comments.
			// Expect: deleting the second Draft Comment returns "delete-comment".
			const review: Pick<ReviewState, "threads"> = {
				threads: [
					{
						id: 1,
						status: "open",
						pendingStatus: null,
						comments: [
							{ id: "c1", role: "reviewer", state: "draft" },
							{ id: "c2", role: "reviewer", state: "draft" },
						],
					},
				],
			};

			expect(planDraftDeletion(review, "c2")).toBe("delete-comment");
		});

		it("returns delete-thread when deleting the first Comment of a Draft Thread while other Draft Threads remain", () => {
			// Setup: never-submitted Review containing two Draft Threads.
			// Expect: deleting the first Comment of one Thread returns "delete-thread".
			const review: Pick<ReviewState, "threads"> = {
				threads: [
					{
						id: 1,
						status: "open",
						pendingStatus: null,
						comments: [{ id: "c1", role: "reviewer", state: "draft" }],
					},
					{
						id: 2,
						status: "open",
						pendingStatus: null,
						comments: [{ id: "c2", role: "reviewer", state: "draft" }],
					},
				],
			};

			expect(planDraftDeletion(review, "c1")).toBe("delete-thread");
		});

		it("returns discard-review when deleting the last Draft Thread of a never-submitted Review (R2)", () => {
			// Setup: never-submitted Review with a single Draft Thread (even with a follow-up Draft reply).
			// Expect: deleting its opening Comment returns "discard-review".
			const review: Pick<ReviewState, "threads"> = {
				threads: [
					{
						id: 1,
						status: "open",
						pendingStatus: null,
						comments: [
							{ id: "c1", role: "reviewer", state: "draft" },
							{ id: "c2", role: "reviewer", state: "draft" },
						],
					},
				],
			};

			expect(planDraftDeletion(review, "c1")).toBe("discard-review");
		});

		it("returns delete-thread when deleting the last Draft Thread after an earlier Submission", () => {
			// Setup: Review that already has one submitted Thread and one new Draft Thread.
			// Expect: deleting the Draft Thread's first Comment returns "delete-thread", not "discard-review".
			const review: Pick<ReviewState, "threads"> = {
				threads: [
					{
						id: 1,
						status: "resolved",
						pendingStatus: null,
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

			expect(planDraftDeletion(review, "c2")).toBe("delete-thread");
		});

		it("throws DraftDeletionError(not-found) when the Comment id does not exist", () => {
			// Setup: Review with one Comment and a request to delete an unknown Comment id.
			// Expect: planDraftDeletion throws DraftDeletionError with code "not-found".
			const review: Pick<ReviewState, "threads"> = {
				threads: [
					{
						id: 1,
						status: "open",
						pendingStatus: null,
						comments: [{ id: "c1", role: "reviewer", state: "draft" }],
					},
				],
			};

			expect(() => planDraftDeletion(review, "missing")).toThrow(
				DraftDeletionError,
			);
			try {
				planDraftDeletion(review, "missing");
			} catch (error) {
				expect(error).toBeInstanceOf(DraftDeletionError);
				expect((error as DraftDeletionError).code).toBe("not-found");
			}
		});

		it("throws DraftDeletionError(invalid-state) when attempting to delete a submitted Comment", () => {
			// Setup: Review containing a submitted Comment.
			// Expect: planDraftDeletion throws DraftDeletionError with code "invalid-state".
			const review: Pick<ReviewState, "threads"> = {
				threads: [
					{
						id: 1,
						status: "open",
						pendingStatus: null,
						comments: [{ id: "c1", role: "reviewer", state: "submitted" }],
					},
				],
			};

			expect(() => planDraftDeletion(review, "c1")).toThrow(DraftDeletionError);
			try {
				planDraftDeletion(review, "c1");
			} catch (error) {
				expect(error).toBeInstanceOf(DraftDeletionError);
				expect((error as DraftDeletionError).code).toBe("invalid-state");
			}
		});
	});

	describe("planCompletion", () => {
		it("lists Open Threads and counts both Draft Comments and pending status changes (R3, S1)", () => {
			// Setup: Review with:
			// - #1: Open submitted Thread with pending resolve and 1 Draft reply (still Open until Submit)
			// - #2: Resolved submitted Thread with pending reopen (0 Open, 1 pending Draft)
			// - #3: Open Draft-only Thread with 1 Draft Comment
			// - #4: Resolved submitted Thread with no Drafts
			// Expect: openThreadIds is [1, 3] and draftCount is 4 (2 Draft Comments + 2 pending changes).
			const review: Pick<ReviewState, "threads"> = {
				threads: [
					{
						id: 1,
						status: "open",
						pendingStatus: "resolve",
						comments: [
							{ id: "c1", role: "reviewer", state: "submitted" },
							{ id: "c2", role: "reviewer", state: "draft" },
						],
					},
					{
						id: 2,
						status: "resolved",
						pendingStatus: "reopen",
						comments: [{ id: "c3", role: "reviewer", state: "submitted" }],
					},
					{
						id: 3,
						status: "open",
						pendingStatus: null,
						comments: [{ id: "c4", role: "reviewer", state: "draft" }],
					},
					{
						id: 4,
						status: "resolved",
						pendingStatus: null,
						comments: [{ id: "c5", role: "reviewer", state: "submitted" }],
					},
				],
			};

			expect(planCompletion(review)).toEqual({
				openThreadIds: [1, 3],
				draftCount: 4,
			});
		});

		it("returns empty openThreadIds and zero draftCount when all Threads are Resolved with no Drafts", () => {
			// Setup: Review where every Thread is Resolved and no Draft Comments or pending changes exist.
			// Expect: openThreadIds is [] and draftCount is 0.
			const review: Pick<ReviewState, "threads"> = {
				threads: [
					{
						id: 1,
						status: "resolved",
						pendingStatus: null,
						comments: [{ id: "c1", role: "reviewer", state: "submitted" }],
					},
				],
			};

			expect(planCompletion(review)).toEqual({
				openThreadIds: [],
				draftCount: 0,
			});
		});
	});
});
