import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CreateThreadRequest, FileDiff } from "../../shared/index.js";
import { Composer } from "./Composer.js";

describe("Composer [unit]", () => {
	afterEach(() => {
		cleanup();
	});

	it("sends side, start, end, snapshot lines, and 3 context lines on each side from the loaded diff", () => {
		// Setup: a 10-line modified file where lines 5..6 on the working side are selected.
		// Expect: submitting the composer emits a line CreateThreadRequest containing the exact
		// snapshot lines (5..6), 3 preceding context lines (2..4), and 3 following context lines (7..9).
		const file: FileDiff = {
			path: "src/example.ts",
			status: "modified",
			reviewable: { kind: "ok" },
			hunks: [
				{
					oldStart: 1,
					oldLines: 10,
					newStart: 1,
					newLines: 10,
					header: "",
					lines: [
						{ kind: "context", oldNo: 1, newNo: 1, text: "line 1" },
						{ kind: "context", oldNo: 2, newNo: 2, text: "line 2" },
						{ kind: "context", oldNo: 3, newNo: 3, text: "line 3" },
						{ kind: "context", oldNo: 4, newNo: 4, text: "line 4" },
						{ kind: "add", newNo: 5, text: "line 5 added" },
						{ kind: "add", newNo: 6, text: "line 6 added" },
						{ kind: "context", oldNo: 5, newNo: 7, text: "line 7" },
						{ kind: "context", oldNo: 6, newNo: 8, text: "line 8" },
						{ kind: "context", oldNo: 7, newNo: 9, text: "line 9" },
						{ kind: "context", oldNo: 8, newNo: 10, text: "line 10" },
					],
				},
			],
		};

		const onSubmit = vi.fn<(req: CreateThreadRequest) => void>();
		const onCancel = vi.fn();

		render(
			<Composer
				target={{
					kind: "line",
					base: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
					file,
					side: "work",
					start: 5,
					end: 6,
				}}
				onSubmit={onSubmit}
				onCancel={onCancel}
			/>,
		);

		const textarea = screen.getByLabelText("Comment body");
		fireEvent.change(textarea, { target: { value: "Please rename these." } });
		fireEvent.click(screen.getByRole("button", { name: "Add Draft" }));

		expect(onSubmit).toHaveBeenCalledTimes(1);
		expect(onSubmit).toHaveBeenCalledWith({
			kind: "line",
			base: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
			path: "src/example.ts",
			basePath: "src/example.ts",
			side: "work",
			start: 5,
			end: 6,
			snapshot: ["line 5 added", "line 6 added"],
			contextBefore: ["line 2", "line 3", "line 4"],
			contextAfter: ["line 7", "line 8", "line 9"],
			body: "Please rename these.",
		});
	});
});
