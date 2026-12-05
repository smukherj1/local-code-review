import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	DiffResponse,
	FileDiff,
	ReviewerStateResponse,
	ThreadDto,
} from "../shared/index.js";
import { App } from "./App.js";
import { UiApiError } from "./api/client.js";
import * as api from "./api/index.js";

vi.mock("./api/index.js", async () => {
	const actual = await vi.importActual<typeof api>("./api/index.js");
	return {
		UiApiError: actual.UiApiError,
		useDiff: vi.fn(),
		useReviewState: vi.fn(),
		useFile: vi.fn(),
		useTree: vi.fn(),
		useCreateThread: vi.fn(() => ({
			mutateAsync: vi.fn(),
			isPending: false,
			error: null,
		})),
		useAddComment: vi.fn(() => ({
			mutateAsync: vi.fn(),
			isPending: false,
			error: null,
		})),
		useEditComment: vi.fn(() => ({
			mutateAsync: vi.fn(),
			isPending: false,
			error: null,
		})),
		useDeleteComment: vi.fn(() => ({
			mutateAsync: vi.fn(),
			isPending: false,
			error: null,
		})),
		useSetPendingStatus: vi.fn(() => ({
			mutateAsync: vi.fn(),
			isPending: false,
			error: null,
		})),
		useClearPendingStatus: vi.fn(() => ({
			mutateAsync: vi.fn(),
			isPending: false,
			error: null,
		})),
		useSubmitReview: vi.fn(() => ({
			mutateAsync: vi.fn(),
			isPending: false,
			error: null,
		})),
		useCompleteReview: vi.fn(() => ({
			mutateAsync: vi.fn(),
			isPending: false,
			error: null,
		})),
		useLoadDiffFile: vi.fn(() => ({
			mutateAsync: vi.fn(),
			isPending: false,
			error: null,
		})),
	};
});

vi.mock("./events/index.js", () => ({
	useUiEvents: vi.fn(),
}));

const mockedUseDiff = vi.mocked(api.useDiff);
const mockedUseReviewState = vi.mocked(api.useReviewState);
const mockedUseCompleteReview = vi.mocked(api.useCompleteReview);

/** Builds a minimal successful TanStack Query result stub. */
function querySuccess<T>(data: T) {
	return {
		data,
		isPending: false,
		isError: false,
		isFetching: false,
		error: null,
		refetch: vi.fn(),
	};
}

/** Sample file diff with 10 lines on the work side. */
function makeFile(): FileDiff {
	return {
		path: "app.ts",
		status: "modified",
		reviewable: { kind: "ok" },
		hunks: [
			{
				oldStart: 1,
				oldLines: 10,
				newStart: 1,
				newLines: 10,
				header: "",
				lines: Array.from({ length: 10 }, (_, idx) => ({
					kind: "context" as const,
					oldNo: idx + 1,
					newNo: idx + 1,
					text: `line ${idx + 1}`,
				})),
			},
		],
	};
}

describe("App document title and newly created Thread pinning [unit]", () => {
	beforeEach(() => {
		vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
		vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
		document.title = "lcr";
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("sets document.title to (<n>) lcr from waitingOnReviewer and leaves it unchanged after a Draft reply", () => {
		// Setup: a Review with 1 Open Thread waiting on the Reviewer (waitingOnReviewer = 1).
		// Expect: document.title becomes "(1) lcr". Adding a Reviewer Draft reply keeps
		// waitingOnReviewer at 1 (ST5), so document.title stays "(1) lcr".
		const diff: DiffResponse = {
			base: "0000000000000000000000000000000000000001",
			snapshot: "0000000000000000000000000000000000000002",
			diff: { kind: "ok", files: [makeFile()] },
			conflicts: [],
			untrackedOverflow: false,
			positions: {
				"1": { path: "app.ts", start: 2, end: 2, outdated: false },
			},
		};

		const baseThread: ThreadDto = {
			id: 1,
			reviewId: "rev-1",
			kind: "line",
			path: "app.ts",
			basePath: "app.ts",
			side: "work",
			start: 2,
			end: 2,
			snapshot: ["line 2"],
			contextBefore: ["line 1"],
			contextAfter: ["line 3"],
			curPath: "app.ts",
			curStart: 2,
			curEnd: 2,
			outdated: false,
			status: "open",
			waitingOn: "reviewer",
			resolvedByRole: null,
			resolvedByLabel: null,
			resolvedAt: null,
			reopenedAt: null,
			pendingStatus: null,
			comments: [
				{
					id: "c1",
					threadId: 1,
					role: "reviewer",
					label: null,
					body: "Initial question",
					state: "submitted",
					submissionId: "sub-1",
					createdAt: 1,
					updatedAt: 1,
				},
				{
					id: "c2",
					threadId: 1,
					role: "author",
					label: "agent",
					body: "Agent reply",
					state: "submitted",
					submissionId: null,
					createdAt: 2,
					updatedAt: 2,
				},
			],
		};

		const initialState: ReviewerStateResponse = {
			review: {
				id: "rev-1",
				baseSha: diff.base,
				startedAt: 1,
				completedAt: null,
			},
			threads: [baseThread],
			waitingOnReviewer: 1,
		};

		mockedUseDiff.mockReturnValue(
			querySuccess(diff) as unknown as ReturnType<typeof api.useDiff>,
		);
		mockedUseReviewState.mockReturnValue(
			querySuccess(initialState) as unknown as ReturnType<
				typeof api.useReviewState
			>,
		);

		const { rerender } = render(<App />);
		expect(document.title).toBe("(1) lcr");

		// Re-render with a Reviewer Draft reply appended; waitingOnReviewer remains 1.
		const stateWithDraft: ReviewerStateResponse = {
			...initialState,
			threads: [
				{
					...baseThread,
					comments: [
						...baseThread.comments,
						{
							id: "c3",
							threadId: 1,
							role: "reviewer",
							label: null,
							body: "Draft follow-up",
							state: "draft",
							submissionId: null,
							createdAt: 3,
							updatedAt: 3,
						},
					],
				},
			],
			waitingOnReviewer: 1,
		};
		mockedUseReviewState.mockReturnValue(
			querySuccess(stateWithDraft) as unknown as ReturnType<
				typeof api.useReviewState
			>,
		);

		rerender(<App />);
		expect(document.title).toBe("(1) lcr");
	});

	it("renders a newly created Thread at its original range even when the server returns a different curStart", () => {
		// Setup: loaded diff has no entry in `positions` for Thread #5 (it was created after the diff loaded).
		// The server's ThreadDto has original start=3, end=4 but relocated curStart=8, curEnd=9.
		// Expect: App renders Thread #5 at its original range (3..4), ignoring curStart/curEnd until Reload.
		const diff: DiffResponse = {
			base: "0000000000000000000000000000000000000001",
			snapshot: "0000000000000000000000000000000000000002",
			diff: { kind: "ok", files: [makeFile()] },
			conflicts: [],
			untrackedOverflow: false,
			positions: {},
		};

		const newlyCreatedThread: ThreadDto = {
			id: 5,
			reviewId: "rev-1",
			kind: "line",
			path: "app.ts",
			basePath: "app.ts",
			side: "work",
			start: 3,
			end: 4,
			snapshot: ["line 3", "line 4"],
			contextBefore: ["line 1", "line 2"],
			contextAfter: ["line 5", "line 6", "line 7"],
			curPath: "app.ts",
			curStart: 8,
			curEnd: 9,
			outdated: false,
			status: "open",
			waitingOn: null,
			resolvedByRole: null,
			resolvedByLabel: null,
			resolvedAt: null,
			reopenedAt: null,
			pendingStatus: null,
			comments: [
				{
					id: "c1",
					threadId: 5,
					role: "reviewer",
					label: null,
					body: "Check lines 3-4",
					state: "draft",
					submissionId: null,
					createdAt: 1,
					updatedAt: 1,
				},
			],
		};

		mockedUseDiff.mockReturnValue(
			querySuccess(diff) as unknown as ReturnType<typeof api.useDiff>,
		);
		mockedUseReviewState.mockReturnValue(
			querySuccess({
				review: {
					id: "rev-1",
					baseSha: diff.base,
					startedAt: 1,
					completedAt: null,
				},
				threads: [newlyCreatedThread],
				waitingOnReviewer: 0,
			}) as unknown as ReturnType<typeof api.useReviewState>,
		);

		const { container } = render(<App />);

		const threadRow = container.querySelector('[data-row-kind="thread"]');
		expect(threadRow).not.toBeNull();
		expect(threadRow?.getAttribute("data-thread-anchor-side")).toBe("work");
		expect(threadRow?.getAttribute("data-thread-anchor-start")).toBe("3");
		expect(threadRow?.getAttribute("data-thread-anchor-end")).toBe("4");
	});

	it("opens the Complete Review dialog with Open Threads and Draft count returned in a 409 open-threads error", async () => {
		// Setup: active Review where `completeReview({ confirm: false })` rejects with a 409
		// `open-threads` `UiApiError` carrying `openThreadIds: [1, 3]` and `draftCount: 2`.
		// Expect: clicking "Complete Review" opens `<CompleteReviewDialog>` listing #1, #3, and
		// "2 unsubmitted drafts"; confirming calls `completeReview({ confirm: true })`.
		const diff: DiffResponse = {
			base: "0000000000000000000000000000000000000001",
			snapshot: "0000000000000000000000000000000000000002",
			diff: { kind: "ok", files: [makeFile()] },
			conflicts: [],
			untrackedOverflow: false,
			positions: {},
		};
		const mutateAsync = vi
			.fn()
			.mockRejectedValueOnce(
				new UiApiError("Open threads remain.", 409, "open-threads", {
					openThreadIds: [1, 3],
					draftCount: 2,
				}),
			)
			.mockResolvedValueOnce({ reviewId: "rev-1", completedAt: 500 });

		mockedUseDiff.mockReturnValue(
			querySuccess(diff) as unknown as ReturnType<typeof api.useDiff>,
		);
		mockedUseReviewState.mockReturnValue(
			querySuccess({
				review: {
					id: "rev-1",
					baseSha: diff.base,
					startedAt: 1,
					completedAt: null,
				},
				threads: [],
				waitingOnReviewer: 0,
			}) as unknown as ReturnType<typeof api.useReviewState>,
		);
		mockedUseCompleteReview.mockReturnValue({
			mutateAsync,
			isPending: false,
			error: null,
		} as unknown as ReturnType<typeof api.useCompleteReview>);

		render(<App />);

		fireEvent.click(screen.getByRole("button", { name: "Complete Review" }));

		const dialog = await screen.findByTestId("complete-review-dialog");
		expect(dialog.textContent).toContain("#1");
		expect(dialog.textContent).toContain("#3");
		expect(screen.getByTestId("complete-draft-count").textContent).toBe(
			"2 unsubmitted drafts",
		);

		const confirmButton = dialog.querySelectorAll("button")[1];
		expect(confirmButton).toBeDefined();
		fireEvent.click(confirmButton as HTMLButtonElement);

		await vi.waitFor(() => {
			expect(mutateAsync).toHaveBeenCalledWith({ confirm: true });
		});
	});

	it("renders conflict and base-missing banners from diff states while keeping Thread controls enabled", () => {
		// Setup: first render with merge conflicts (`conflicts: ["app.ts", "other.ts"]`), then
		//   re-render with `diff: { kind: "base-missing" }` and an active Review having a Draft
		//   Comment and an Open Line Thread.
		// Expect: both banners render with the expected details, and Workspace Thread creation,
		//   Line Thread reply/resolve controls, and Submit remain enabled.
		const lineThread: ThreadDto = {
			id: 7,
			reviewId: "rev-1",
			kind: "line",
			path: "app.ts",
			basePath: "app.ts",
			side: "work",
			start: 2,
			end: 2,
			snapshot: ["line 2"],
			contextBefore: ["line 1"],
			contextAfter: ["line 3"],
			curPath: "app.ts",
			curStart: 2,
			curEnd: 2,
			outdated: false,
			status: "open",
			waitingOn: "author",
			resolvedByRole: null,
			resolvedByLabel: null,
			resolvedAt: null,
			reopenedAt: null,
			pendingStatus: null,
			comments: [
				{
					id: "c1",
					threadId: 7,
					role: "reviewer",
					label: null,
					body: "Needs review",
					state: "submitted",
					submissionId: "sub-1",
					createdAt: 1,
					updatedAt: 1,
				},
				{
					id: "c2",
					threadId: 7,
					role: "reviewer",
					label: null,
					body: "Draft follow-up",
					state: "draft",
					submissionId: null,
					createdAt: 2,
					updatedAt: 2,
				},
			],
		};

		mockedUseReviewState.mockReturnValue(
			querySuccess({
				review: {
					id: "rev-1",
					baseSha: "abcdef1234567890abcdef1234567890abcdef12",
					startedAt: 1,
					completedAt: null,
				},
				threads: [lineThread],
				waitingOnReviewer: 0,
			}) as unknown as ReturnType<typeof api.useReviewState>,
		);

		// 1. Conflicts state with ok diff.
		mockedUseDiff.mockReturnValue(
			querySuccess({
				base: "abcdef1234567890abcdef1234567890abcdef12",
				snapshot: "0000000000000000000000000000000000000002",
				diff: { kind: "ok", files: [makeFile()] },
				conflicts: ["app.ts", "other.ts"],
				untrackedOverflow: false,
				positions: {
					"7": { path: "app.ts", start: 2, end: 2, outdated: false },
				},
			}) as unknown as ReturnType<typeof api.useDiff>,
		);

		const { rerender } = render(<App />);

		const conflictsBanner = screen.getByTestId("conflicts-banner");
		expect(conflictsBanner.textContent).toContain("app.ts, other.ts");
		expect(screen.queryByTestId("base-missing-banner")).toBeNull();
		expect(
			(
				screen.getByRole("button", {
					name: "New Workspace Thread",
				}) as HTMLButtonElement
			).disabled,
		).toBe(false);
		expect(
			(screen.getByRole("button", { name: "Submit" }) as HTMLButtonElement)
				.disabled,
		).toBe(false);

		// 2. Base-missing state: banner renders and Thread controls (reply, resolve, Submit, Workspace Thread) stay enabled.
		mockedUseDiff.mockReturnValue(
			querySuccess({
				base: "abcdef1234567890abcdef1234567890abcdef12",
				snapshot: "0000000000000000000000000000000000000003",
				diff: { kind: "base-missing" },
				conflicts: [],
				untrackedOverflow: false,
				positions: {
					"7": { path: "app.ts", start: 2, end: 2, outdated: false },
				},
			}) as unknown as ReturnType<typeof api.useDiff>,
		);

		rerender(<App />);

		expect(screen.queryByTestId("conflicts-banner")).toBeNull();
		const baseMissingBanner = screen.getByTestId("base-missing-banner");
		expect(baseMissingBanner.textContent).toContain("abcdef1");
		expect(
			(
				screen.getByRole("button", {
					name: "New Workspace Thread",
				}) as HTMLButtonElement
			).disabled,
		).toBe(false);
		expect(
			(screen.getByRole("button", { name: "Submit" }) as HTMLButtonElement)
				.disabled,
		).toBe(false);
		expect(
			(screen.getByRole("button", { name: "Resolve" }) as HTMLButtonElement)
				.disabled,
		).toBe(false);
		expect(
			(
				screen.getByPlaceholderText(
					"Reply (saved as Draft)…",
				) as HTMLTextAreaElement
			).disabled,
		).toBe(false);
	});
});
