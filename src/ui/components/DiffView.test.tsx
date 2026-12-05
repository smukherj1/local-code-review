import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiffLine, DiffResponse, FileDiff } from "../../shared/index.js";
import { App } from "../App.js";
import * as api from "../api/index.js";

vi.mock("../api/index.js", () => ({
	useDiff: vi.fn(),
	useReviewState: vi.fn(),
	useFile: vi.fn(),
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
}));

vi.mock("../events/index.js", () => ({
	useUiEvents: vi.fn(),
}));

const mockedUseDiff = vi.mocked(api.useDiff);
const mockedUseReviewState = vi.mocked(api.useReviewState);

/** Builds a minimal TanStack Query result stub for `useDiff` and `useReviewState`. */
function querySuccess<T>(data: T) {
	return {
		data,
		isPending: false,
		isError: false,
		isFetching: false,
		error: null,
		refetch: vi.fn(),
	} as unknown as ReturnType<typeof api.useDiff>;
}

/** Builds a `DiffResponse` fixture containing the given files. */
function makeDiffResponse(
	files: readonly FileDiff[],
	options?: { readonly untrackedOverflow?: boolean },
): DiffResponse {
	return {
		base: "0000000000000000000000000000000000000001",
		snapshot: "0000000000000000000000000000000000000002",
		diff: { kind: "ok", files },
		conflicts: [],
		untrackedOverflow: options?.untrackedOverflow ?? false,
		positions: {},
	};
}

describe("DiffView and App [unit]", () => {
	beforeEach(() => {
		// Give headless DOM containers a realistic viewport size so TanStack Virtual computes visible rows.
		vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
		vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("renders hunk headers, line numbers, and add/delete/context markers matching the hunks", () => {
		// Setup: mock useDiff with two changed files; the first has context, del, and add lines.
		const files: FileDiff[] = [
			{
				path: "notes.txt",
				status: "modified",
				reviewable: { kind: "ok" },
				hunks: [
					{
						oldStart: 10,
						oldLines: 3,
						newStart: 10,
						newLines: 3,
						header: "section()",
						lines: [
							{ kind: "context", oldNo: 10, newNo: 10, text: "line ten" },
							{ kind: "del", oldNo: 11, text: "old eleven" },
							{ kind: "add", newNo: 11, text: "new eleven" },
							{ kind: "context", oldNo: 12, newNo: 12, text: "line twelve" },
						],
					},
				],
			},
			{
				path: "second.txt",
				status: "added",
				reviewable: { kind: "ok" },
				hunks: [
					{
						oldStart: 0,
						oldLines: 0,
						newStart: 1,
						newLines: 1,
						header: "",
						lines: [{ kind: "add", newNo: 1, text: "brand new file" }],
					},
				],
			},
		];

		mockedUseDiff.mockReturnValue(querySuccess(makeDiffResponse(files)));
		mockedUseReviewState.mockReturnValue(
			querySuccess({
				review: null,
				threads: [],
				waitingOnReviewer: 0,
			}) as unknown as ReturnType<typeof api.useReviewState>,
		);

		// Render App; expects the first file to be selected and its hunk rows to match exactly.
		const { container } = render(<App />);

		const hunkHeader = container.querySelector('[data-row-kind="hunk-header"]');
		expect(hunkHeader?.textContent).toBe("@@ -10,3 +10,3 @@ section()");

		const lineRows = Array.from(
			container.querySelectorAll(
				'[data-row-kind="context"], [data-row-kind="add"], [data-row-kind="del"]',
			),
		);
		expect(lineRows).toHaveLength(4);

		const renderedSummary = lineRows.map((row) => ({
			kind: row.getAttribute("data-row-kind"),
			oldNo: row.querySelector('[data-testid="old-line-no"]')?.textContent,
			newNo: row.querySelector('[data-testid="new-line-no"]')?.textContent,
			marker: row.querySelector('[data-testid="line-marker"]')?.textContent,
		}));

		expect(renderedSummary).toEqual([
			{ kind: "context", oldNo: "10", newNo: "10", marker: " " },
			{ kind: "del", oldNo: "11", newNo: "", marker: "-" },
			{ kind: "add", oldNo: "", newNo: "11", marker: "+" },
			{ kind: "context", oldNo: "12", newNo: "12", marker: " " },
		]);

		// Clicking the second file in the sidebar switches DiffView to that file.
		fireEvent.click(screen.getByRole("button", { name: /second\.txt/ }));
		expect(screen.getByText("brand new file")).toBeTruthy();
	});

	it("virtualises a 20,000-line file so only visible rows are mounted in the DOM", () => {
		// Setup: mock useDiff with a single added file containing 20,000 lines.
		const totalLines = 20_000;
		const lines: DiffLine[] = Array.from({ length: totalLines }, (_, idx) => ({
			kind: "add",
			newNo: idx + 1,
			text: `line ${idx + 1}`,
		}));

		const bigFile: FileDiff = {
			path: "huge.txt",
			status: "added",
			reviewable: { kind: "ok" },
			hunks: [
				{
					oldStart: 0,
					oldLines: 0,
					newStart: 1,
					newLines: totalLines,
					header: "",
					lines,
				},
			],
		};

		mockedUseDiff.mockReturnValue(querySuccess(makeDiffResponse([bigFile])));
		mockedUseReviewState.mockReturnValue(
			querySuccess({
				review: null,
				threads: [],
				waitingOnReviewer: 0,
			}) as unknown as ReturnType<typeof api.useReviewState>,
		);

		// Render App; expects TanStack Virtual to mount only the viewport + overscan rows.
		const { container } = render(<App />);
		const renderedRows = container.querySelectorAll("[data-row-kind]");

		expect(renderedRows.length).toBeGreaterThan(0);
		expect(renderedRows.length).toBeLessThan(200);
	});

	it('renders a "Load anyway" button for collapsed files and "changed, not reviewable" for binary files', async () => {
		// Setup: mock useDiff with one collapsed lockfile and one binary file, plus a
		// mocked useLoadDiffFile mutation returning the lockfile's hunks when clicked.
		// Expect: the collapsed file renders "Load anyway" and clicking it loads its hunks;
		// switching to the binary file renders "changed, not reviewable".
		const collapsedFile: FileDiff = {
			path: "package-lock.json",
			status: "modified",
			reviewable: { kind: "collapsed", reason: "lockfile" },
			hunks: [],
		};
		const binaryFile: FileDiff = {
			path: "logo.png",
			status: "added",
			reviewable: { kind: "binary" },
			hunks: [],
		};
		const mutateAsync = vi.fn().mockResolvedValue({
			path: "package-lock.json",
			reviewable: { kind: "ok" },
			hunks: [
				{
					oldStart: 1,
					oldLines: 1,
					newStart: 1,
					newLines: 1,
					header: "",
					lines: [
						{ kind: "del", oldNo: 1, text: '"version": "1.0.0"' },
						{ kind: "add", newNo: 1, text: '"version": "1.0.1"' },
					],
				},
			],
		});
		vi.mocked(api.useLoadDiffFile).mockReturnValue({
			mutateAsync,
			isPending: false,
			error: null,
		} as unknown as ReturnType<typeof api.useLoadDiffFile>);
		mockedUseDiff.mockReturnValue(
			querySuccess(makeDiffResponse([collapsedFile, binaryFile])),
		);
		mockedUseReviewState.mockReturnValue(
			querySuccess({
				review: null,
				threads: [],
				waitingOnReviewer: 0,
			}) as unknown as ReturnType<typeof api.useReviewState>,
		);

		render(<App />);

		expect(screen.getByTestId("collapsed-file-notice")).toBeTruthy();
		const loadButton = screen.getByRole("button", { name: "Load anyway" });
		fireEvent.click(loadButton);

		expect(mutateAsync).toHaveBeenCalledWith({
			snapshot: "0000000000000000000000000000000000000002",
			path: "package-lock.json",
		});
		expect(await screen.findByText('"version": "1.0.1"')).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: /logo\.png/ }));
		const binaryNotice = screen.getByTestId("binary-file-notice");
		expect(binaryNotice.textContent).toContain("changed, not reviewable");
	});

	it('renders the "did you forget a .gitignore?" banner when untrackedOverflow is true', () => {
		// Setup: mock useDiff with untrackedOverflow=true and an empty file list.
		// Expect: the untracked-overflow warning banner is rendered with the gitignore hint.
		mockedUseDiff.mockReturnValue(
			querySuccess(makeDiffResponse([], { untrackedOverflow: true })),
		);
		mockedUseReviewState.mockReturnValue(
			querySuccess({
				review: null,
				threads: [],
				waitingOnReviewer: 0,
			}) as unknown as ReturnType<typeof api.useReviewState>,
		);

		render(<App />);

		const banner = screen.getByTestId("untracked-overflow-banner");
		expect(banner.textContent).toContain("did you forget a .gitignore?");
	});
});
