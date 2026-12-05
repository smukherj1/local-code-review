import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CompleteReviewDialog } from "./CompleteReviewDialog.js";

afterEach(() => {
	cleanup();
});

describe("CompleteReviewDialog [unit]", () => {
	it("lists the Open Thread ids and unsubmitted Draft count returned in the 409 response", () => {
		// Setup: dialog opened with Open Threads #2 and #5 and 3 unsubmitted Drafts.
		// Expect: each Open Thread id and the Draft count are displayed, and Cancel / Complete Review
		// invoke their respective callbacks.
		const onConfirm = vi.fn();
		const onCancel = vi.fn();

		render(
			<CompleteReviewDialog
				open={true}
				openThreadIds={[2, 5]}
				draftCount={3}
				onConfirm={onConfirm}
				onCancel={onCancel}
			/>,
		);

		const dialog = screen.getByTestId("complete-review-dialog");
		expect(dialog.getAttribute("role")).toBe("dialog");

		const threadList = screen.getByTestId("complete-open-threads");
		expect(threadList.textContent).toContain("#2");
		expect(threadList.textContent).toContain("#5");
		expect(screen.getByTestId("complete-draft-count").textContent).toBe(
			"3 unsubmitted drafts",
		);

		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(onCancel).toHaveBeenCalledTimes(1);

		fireEvent.click(screen.getByRole("button", { name: "Complete Review" }));
		expect(onConfirm).toHaveBeenCalledTimes(1);
	});

	it("renders nothing when closed", () => {
		// Setup: dialog with `open={false}`.
		// Expect: nothing is rendered into the DOM.
		render(
			<CompleteReviewDialog
				open={false}
				openThreadIds={[1]}
				draftCount={1}
				onConfirm={vi.fn()}
				onCancel={vi.fn()}
			/>,
		);

		expect(screen.queryByTestId("complete-review-dialog")).toBeNull();
	});
});
