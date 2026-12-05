import { describe, expect, it } from "vitest";
import type { ReviewState } from "./model.js";
import {
	checkPendingStatus,
	planAuthorStatus,
	planSubmission,
} from "./threads.js";

const NOW = 1_700_000_000_500;

describe("threads [unit]", () => {
	describe("planSubmission", () => {
		it("marks all Draft Comments across Threads as submitted", () => {
			// Setup: Review with submitted Comments and multiple Draft Comments across two Threads.
			// Expect: only the Draft Comment ids appear in commentIdsToSubmit, and no status changes occur.
			const review: Pick<ReviewState, "threads"> = {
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
						status: "open",
						pendingStatus: null,
						comments: [{ id: "c4", role: "reviewer", state: "draft" }],
					},
				],
			};

			expect(planSubmission(review, NOW)).toEqual({
				commentIdsToSubmit: ["c3", "c4"],
				appliedStatusChanges: [],
				skippedStatusChanges: [],
				reopenedByComment: [],
			});
		});

		it("applies a pending resolve on an Open Thread recording Reviewer and timestamp", () => {
			// Setup: Open Thread with a pending resolve and no new Draft Comments.
			// Expect: appliedStatusChanges records resolve with resolvedByRole: "reviewer" and resolvedAt: NOW.
			const review: Pick<ReviewState, "threads"> = {
				threads: [
					{
						id: 10,
						status: "open",
						pendingStatus: "resolve",
						comments: [
							{ id: "c1", role: "reviewer", state: "submitted" },
							{ id: "c2", role: "author", state: "submitted" },
						],
					},
				],
			};

			expect(planSubmission(review, NOW)).toEqual({
				commentIdsToSubmit: [],
				appliedStatusChanges: [
					{
						threadId: 10,
						change: "resolve",
						nextStatus: "resolved",
						resolvedByRole: "reviewer",
						resolvedAt: NOW,
					},
				],
				skippedStatusChanges: [],
				reopenedByComment: [],
			});
		});

		it("skips a pending resolve when the Author already resolved first (ST4)", () => {
			// Setup: Thread already in "resolved" status while Reviewer still has a pending "resolve".
			// Expect: skippedStatusChanges records it so original Author resolver/timestamp are preserved.
			const review: Pick<ReviewState, "threads"> = {
				threads: [
					{
						id: 11,
						status: "resolved",
						pendingStatus: "resolve",
						comments: [
							{ id: "c1", role: "reviewer", state: "submitted" },
							{ id: "c2", role: "author", state: "submitted" },
						],
					},
				],
			};

			expect(planSubmission(review, NOW)).toEqual({
				commentIdsToSubmit: [],
				appliedStatusChanges: [],
				skippedStatusChanges: [{ threadId: 11, change: "resolve" }],
				reopenedByComment: [],
			});
		});

		it("applies a pending reopen on a Resolved Thread and skips an already-Open Thread", () => {
			// Setup: Thread #12 is Resolved with pending reopen; Thread #13 is already Open with pending reopen.
			// Expect: #12 appears in appliedStatusChanges with reopenedAt: NOW; #13 appears in skippedStatusChanges.
			const review: Pick<ReviewState, "threads"> = {
				threads: [
					{
						id: 12,
						status: "resolved",
						pendingStatus: "reopen",
						comments: [{ id: "c1", role: "reviewer", state: "submitted" }],
					},
					{
						id: 13,
						status: "open",
						pendingStatus: "reopen",
						comments: [{ id: "c2", role: "reviewer", state: "submitted" }],
					},
				],
			};

			expect(planSubmission(review, NOW)).toEqual({
				commentIdsToSubmit: [],
				appliedStatusChanges: [
					{
						threadId: 12,
						change: "reopen",
						nextStatus: "open",
						reopenedAt: NOW,
					},
				],
				skippedStatusChanges: [{ threadId: 13, change: "reopen" }],
				reopenedByComment: [],
			});
		});

		it("reopens a Resolved Thread when a Reviewer Draft Comment lands without a pending resolve (ST3)", () => {
			// Setup: Resolved Thread with a Reviewer Draft reply and no pendingStatus.
			// Expect: the reply is submitted and the Thread is added to reopenedByComment.
			const review: Pick<ReviewState, "threads"> = {
				threads: [
					{
						id: 14,
						status: "resolved",
						pendingStatus: null,
						comments: [
							{ id: "c1", role: "reviewer", state: "submitted" },
							{ id: "c2", role: "reviewer", state: "draft" },
						],
					},
				],
			};

			expect(planSubmission(review, NOW)).toEqual({
				commentIdsToSubmit: ["c2"],
				appliedStatusChanges: [],
				skippedStatusChanges: [],
				reopenedByComment: [{ threadId: 14, reopenedAt: NOW }],
			});
		});

		it("lets a pending resolve win when combined with a Draft reply on an Open Thread", () => {
			// Setup: Open Thread with both a Reviewer Draft reply and a pending "resolve".
			// Expect: the reply is submitted as closing Comment and the Thread transitions to Resolved.
			const review: Pick<ReviewState, "threads"> = {
				threads: [
					{
						id: 15,
						status: "open",
						pendingStatus: "resolve",
						comments: [
							{ id: "c1", role: "reviewer", state: "submitted" },
							{ id: "c2", role: "author", state: "submitted" },
							{ id: "c3", role: "reviewer", state: "draft" },
						],
					},
				],
			};

			expect(planSubmission(review, NOW)).toEqual({
				commentIdsToSubmit: ["c3"],
				appliedStatusChanges: [
					{
						threadId: 15,
						change: "resolve",
						nextStatus: "resolved",
						resolvedByRole: "reviewer",
						resolvedAt: NOW,
					},
				],
				skippedStatusChanges: [],
				reopenedByComment: [],
			});
		});

		it("lets a pending resolve win over ST3 comment-reopen when the Thread is already Resolved", () => {
			// Setup: Thread already Resolved (Author resolved first) with Reviewer Draft reply and pending resolve.
			// Expect: the reply is submitted, the pending resolve is skipped (preserving Author resolver),
			// and reopenedByComment stays empty so the Thread remains Resolved.
			const review: Pick<ReviewState, "threads"> = {
				threads: [
					{
						id: 16,
						status: "resolved",
						pendingStatus: "resolve",
						comments: [
							{ id: "c1", role: "reviewer", state: "submitted" },
							{ id: "c2", role: "author", state: "submitted" },
							{ id: "c3", role: "reviewer", state: "draft" },
						],
					},
				],
			};

			expect(planSubmission(review, NOW)).toEqual({
				commentIdsToSubmit: ["c3"],
				appliedStatusChanges: [],
				skippedStatusChanges: [{ threadId: 16, change: "resolve" }],
				reopenedByComment: [],
			});
		});

		it("does not double-report reopen when a Draft reply accompanies a pending reopen on a Resolved Thread", () => {
			// Setup: Resolved Thread with both a Reviewer Draft reply and an explicit pending "reopen".
			// Expect: the reply is submitted, appliedStatusChanges records the reopen, and reopenedByComment is empty.
			const review: Pick<ReviewState, "threads"> = {
				threads: [
					{
						id: 17,
						status: "resolved",
						pendingStatus: "reopen",
						comments: [
							{ id: "c1", role: "reviewer", state: "submitted" },
							{ id: "c2", role: "reviewer", state: "draft" },
						],
					},
				],
			};

			expect(planSubmission(review, NOW)).toEqual({
				commentIdsToSubmit: ["c2"],
				appliedStatusChanges: [
					{
						threadId: 17,
						change: "reopen",
						nextStatus: "open",
						reopenedAt: NOW,
					},
				],
				skippedStatusChanges: [],
				reopenedByComment: [],
			});
		});

		it("returns empty arrays when a Review has no Drafts", () => {
			// Setup: Review with only submitted Comments and no pending status changes.
			// Expect: every list in SubmissionPlan is empty.
			const review: Pick<ReviewState, "threads"> = {
				threads: [
					{
						id: 18,
						status: "open",
						pendingStatus: null,
						comments: [{ id: "c1", role: "reviewer", state: "submitted" }],
					},
				],
			};

			expect(planSubmission(review, NOW)).toEqual({
				commentIdsToSubmit: [],
				appliedStatusChanges: [],
				skippedStatusChanges: [],
				reopenedByComment: [],
			});
		});
	});

	describe("checkPendingStatus", () => {
		it("rejects resolve and reopen on a never-submitted Thread", () => {
			// Setup: Draft-only Thread (no submitted Comments).
			// Expect: both "resolve" and "reopen" fail with reason "thread-not-submitted".
			const draftThread = {
				status: "open" as const,
				comments: [
					{ id: "c1", role: "reviewer" as const, state: "draft" as const },
				],
			};

			const resolveCheck = checkPendingStatus(draftThread, "resolve");
			const reopenCheck = checkPendingStatus(draftThread, "reopen");

			expect(resolveCheck).toMatchObject({
				kind: "invalid-state",
				reason: "thread-not-submitted",
			});
			expect(reopenCheck).toMatchObject({
				kind: "invalid-state",
				reason: "thread-not-submitted",
			});
		});

		it("rejects a pending change toward the state the Thread already holds", () => {
			// Setup: submitted Open Thread and submitted Resolved Thread.
			// Expect: reopen on Open and resolve on Resolved both fail with reason "already-in-state".
			const openSubmitted = {
				status: "open" as const,
				comments: [
					{ id: "c1", role: "reviewer" as const, state: "submitted" as const },
				],
			};
			const resolvedSubmitted = {
				status: "resolved" as const,
				comments: [
					{ id: "c2", role: "reviewer" as const, state: "submitted" as const },
				],
			};

			expect(checkPendingStatus(openSubmitted, "reopen")).toMatchObject({
				kind: "invalid-state",
				reason: "already-in-state",
			});
			expect(checkPendingStatus(resolvedSubmitted, "resolve")).toMatchObject({
				kind: "invalid-state",
				reason: "already-in-state",
			});
		});

		it("accepts valid pending status transitions on submitted Threads", () => {
			// Setup: submitted Open Thread and submitted Resolved Thread.
			// Expect: resolve on Open and reopen on Resolved return { kind: "ok" }.
			const openSubmitted = {
				status: "open" as const,
				comments: [
					{ id: "c1", role: "reviewer" as const, state: "submitted" as const },
				],
			};
			const resolvedSubmitted = {
				status: "resolved" as const,
				comments: [
					{ id: "c2", role: "reviewer" as const, state: "submitted" as const },
				],
			};

			expect(checkPendingStatus(openSubmitted, "resolve")).toEqual({
				kind: "ok",
			});
			expect(checkPendingStatus(resolvedSubmitted, "reopen")).toEqual({
				kind: "ok",
			});
		});
	});

	describe("planAuthorStatus", () => {
		it("reports whether an Author resolve or reopen changes Thread status", () => {
			// Setup: all four combinations of current status and requested Author status change.
			// Expect: changed is true only when current status differs from target status.
			expect(planAuthorStatus({ status: "open" }, "resolve")).toEqual({
				changed: true,
			});
			expect(planAuthorStatus({ status: "resolved" }, "resolve")).toEqual({
				changed: false,
			});
			expect(planAuthorStatus({ status: "resolved" }, "reopen")).toEqual({
				changed: true,
			});
			expect(planAuthorStatus({ status: "open" }, "reopen")).toEqual({
				changed: false,
			});
		});
	});
});
