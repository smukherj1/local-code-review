import {
	cleanup,
	fireEvent,
	render,
	screen,
	within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FileDiff } from "../../shared/index.js";
import { FileSidebar } from "./FileSidebar.js";

describe("FileSidebar [unit]", () => {
	afterEach(() => {
		cleanup();
	});

	it("shows an unchanged file with a Line Thread in the Commented group and toggles to the full tree", () => {
		// Setup: one changed file (`src/changed.ts`), one unchanged file with a Line Thread
		//   (`src/commented.ts`), and a full workspace tree containing three files.
		// Expect:
		//   - By default, Changed files lists `src/changed.ts`, and the Commented group lists
		//     `src/commented.ts`; `src/plain.ts` is not shown yet.
		//   - Clicking "Full tree" shows all three files in the tree, and clicking a file invokes onSelectFile.
		const changedFiles: FileDiff[] = [
			{
				path: "src/changed.ts",
				status: "modified",
				reviewable: { kind: "ok" },
				hunks: [],
			},
		];
		const treeFiles = ["src/changed.ts", "src/commented.ts", "src/plain.ts"];
		const onSelectFile = vi.fn();

		render(
			<FileSidebar
				files={changedFiles}
				treeFiles={treeFiles}
				commentedUnchangedPaths={["src/commented.ts"]}
				selectedPath="src/changed.ts"
				onSelectFile={onSelectFile}
			/>,
		);

		const changedList = screen.getByTestId("changed-files-list");
		expect(within(changedList).getByText("src/changed.ts")).toBeTruthy();
		expect(within(changedList).queryByText("src/commented.ts")).toBeNull();

		const commentedGroup = screen.getByTestId("commented-group");
		expect(within(commentedGroup).getByText("src/commented.ts")).toBeTruthy();
		expect(screen.queryByText("src/plain.ts")).toBeNull();

		// Clicking the commented unchanged file selects it.
		fireEvent.click(
			within(commentedGroup).getByRole("button", {
				name: /src\/commented\.ts/,
			}),
		);
		expect(onSelectFile).toHaveBeenCalledWith("src/commented.ts");

		// Toggling "Full tree" shows every file in the tree.
		fireEvent.click(screen.getByRole("button", { name: "Full tree" }));
		const fullTreeList = screen.getByTestId("full-tree-list");
		expect(within(fullTreeList).getByText("src/changed.ts")).toBeTruthy();
		expect(within(fullTreeList).getByText("src/commented.ts")).toBeTruthy();
		expect(within(fullTreeList).getByText("src/plain.ts")).toBeTruthy();

		fireEvent.click(
			within(fullTreeList).getByRole("button", { name: /src\/plain\.ts/ }),
		);
		expect(onSelectFile).toHaveBeenCalledWith("src/plain.ts");
	});
});
