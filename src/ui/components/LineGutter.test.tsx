import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateThreadRequest, FileDiff } from "../../shared/index.js";
import { DiffView } from "./DiffView.js";

describe("LineGutter shift-click range snapping [unit]", () => {
	beforeEach(() => {
		vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
		vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("snaps a shift-click from a deleted line onto an added line to the side where selection started", () => {
		// Setup: a modified file with two deleted lines (base 11..12) followed by two added lines (work 11..12).
		// Action: click base line 11 (deleted), then shift-click work line 12 (added).
		// Expect: the selection stays on side "base" and snaps to lines 11..12 on the base side,
		// so submitting the composer sends side="base", start=11, end=12.
		const file: FileDiff = {
			path: "snap.ts",
			status: "modified",
			reviewable: { kind: "ok" },
			hunks: [
				{
					oldStart: 10,
					oldLines: 4,
					newStart: 10,
					newLines: 4,
					header: "",
					lines: [
						{ kind: "context", oldNo: 10, newNo: 10, text: "ctx 10" },
						{ kind: "del", oldNo: 11, text: "old 11" },
						{ kind: "del", oldNo: 12, text: "old 12" },
						{ kind: "add", newNo: 11, text: "new 11" },
						{ kind: "add", newNo: 12, text: "new 12" },
						{ kind: "context", oldNo: 13, newNo: 13, text: "ctx 13" },
					],
				},
			],
		};

		const onCreateThread = vi.fn<(req: CreateThreadRequest) => void>();
		const queryClient = new QueryClient();

		render(
			<QueryClientProvider client={queryClient}>
				<DiffView
					file={file}
					layout="unified"
					base="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
					onCreateThread={onCreateThread}
				/>
			</QueryClientProvider>,
		);

		// Start selection on deleted line 11 (base side).
		fireEvent.click(
			screen.getByRole("button", { name: "Comment on base line 11" }),
		);
		// Shift-click onto added line 12 (work side).
		fireEvent.click(
			screen.getByRole("button", { name: "Comment on work line 12" }),
			{ shiftKey: true },
		);

		const textarea = screen.getByLabelText("Comment body");
		fireEvent.change(textarea, { target: { value: "Why remove these?" } });
		fireEvent.click(screen.getByRole("button", { name: "Add Draft" }));

		expect(onCreateThread).toHaveBeenCalledTimes(1);
		expect(onCreateThread).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: "line",
				side: "base",
				start: 11,
				end: 12,
				snapshot: ["old 11", "old 12"],
			}),
		);
	});
});
