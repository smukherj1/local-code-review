import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FuzzyFinder, rankFuzzyPaths } from "./FuzzyFinder.js";

describe("FuzzyFinder [unit]", () => {
	afterEach(() => {
		cleanup();
	});

	it("ranks src/ui/App.tsx first for the query 'uiapp' and selects it on Enter", () => {
		// Setup: render <FuzzyFinder> open with a realistic workspace tree containing distractors
		//   that also match the subsequence `u-i-a-p-p` across deeper or non-boundary positions.
		// Expect: typing "uiapp" ranks `src/ui/App.tsx` first, and pressing Enter invokes
		//   onSelect("src/ui/App.tsx") and closes the modal.
		const files = [
			"src/utils/initial_application_config.ts",
			"src/server/http/ui-routes.ts",
			"src/ui/App.module.css",
			"src/ui/App.test.tsx",
			"src/ui/App.tsx",
			"src/ui/api/parser.ts",
			"README.md",
		];
		const onSelect = vi.fn();
		const onClose = vi.fn();

		render(
			<FuzzyFinder
				open={true}
				files={files}
				onSelect={onSelect}
				onClose={onClose}
			/>,
		);

		const input = screen.getByLabelText("Filter files");
		fireEvent.change(input, { target: { value: "uiapp" } });

		const items = screen.getAllByTestId("fuzzy-finder-item");
		expect(items.length).toBeGreaterThan(0);
		expect(items[0]?.textContent).toBe("src/ui/App.tsx");

		// Pure ranker agrees.
		const ranked = rankFuzzyPaths("uiapp", files);
		expect(ranked[0]?.path).toBe("src/ui/App.tsx");

		fireEvent.keyDown(input, { key: "Enter" });
		expect(onSelect).toHaveBeenCalledWith("src/ui/App.tsx");
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it("supports Escape to close without selecting", () => {
		// Setup: open <FuzzyFinder> and press Escape in the filter input.
		// Expect: onClose is called and onSelect is not called.
		const onSelect = vi.fn();
		const onClose = vi.fn();

		render(
			<FuzzyFinder
				open={true}
				files={["src/ui/App.tsx"]}
				onSelect={onSelect}
				onClose={onClose}
			/>,
		);

		fireEvent.keyDown(screen.getByLabelText("Filter files"), { key: "Escape" });
		expect(onClose).toHaveBeenCalledTimes(1);
		expect(onSelect).not.toHaveBeenCalled();
	});
});
