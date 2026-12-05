import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThreadDto, ThreadPosition } from "../../shared/index.js";
import { ThreadPanel } from "./ThreadPanel.js";

/** Helper to construct a Line Thread DTO for `<ThreadPanel>` unit tests. */
function makeLineThread(options: {
	id: number;
	path: string;
	start: number;
	status: "open" | "resolved";
	waitingOn: "reviewer" | "author" | null;
	outdated?: boolean;
	commentAt: number;
	body: string;
}): ThreadDto {
	return {
		id: options.id,
		reviewId: "rev-1",
		kind: "line",
		path: options.path,
		basePath: options.path,
		side: "work",
		start: options.start,
		end: options.start,
		snapshot: ["const x = 1;"],
		contextBefore: [],
		contextAfter: [],
		curPath: options.path,
		curStart: options.start,
		curEnd: options.start,
		outdated: options.outdated ?? false,
		status: options.status,
		waitingOn: options.waitingOn,
		resolvedByRole: options.status === "resolved" ? "author" : null,
		resolvedByLabel: options.status === "resolved" ? "agent" : null,
		resolvedAt: options.status === "resolved" ? options.commentAt : null,
		reopenedAt: null,
		pendingStatus: null,
		comments: [
			{
				id: `c-${options.id}`,
				threadId: options.id,
				role: options.waitingOn === "reviewer" ? "author" : "reviewer",
				label: null,
				body: options.body,
				state: "submitted",
				submissionId: "sub-1",
				createdAt: options.commentAt,
				updatedAt: options.commentAt,
			},
		],
	};
}

/** Reads the rendered Thread ids in list order from `<ThreadPanel>`. */
function renderedThreadIds(container: HTMLElement): number[] {
	return Array.from(
		container.querySelectorAll("[data-testid^='thread-panel-item-']"),
	).map((el) =>
		Number(
			(el.getAttribute("data-testid") ?? "").replace("thread-panel-item-", ""),
		),
	);
}

describe("<ThreadPanel> (U3) [unit]", () => {
	afterEach(() => {
		cleanup();
	});

	it("sorts by latest activity (newest Comment first) and filters by status, waiting-on, and Outdated", () => {
		// Setup: 4 Threads covering combinations of Open/Resolved, waitingOn reviewer/author/null,
		// Outdated/current, and distinct Comment timestamps.
		// Expect: default latest-activity sort orders newest Comment first (#3, #2, #4, #1),
		// each filter shows only matching Threads, and clicking a Thread calls onSelectThread.
		const threads: ThreadDto[] = [
			makeLineThread({
				id: 1,
				path: "a.ts",
				start: 10,
				status: "open",
				waitingOn: "author",
				outdated: false,
				commentAt: 1_000,
				body: "Oldest comment",
			}),
			makeLineThread({
				id: 2,
				path: "b.ts",
				start: 20,
				status: "open",
				waitingOn: "reviewer",
				outdated: true,
				commentAt: 3_000,
				body: "Agent replied on outdated line",
			}),
			makeLineThread({
				id: 3,
				path: "c.ts",
				start: 5,
				status: "resolved",
				waitingOn: null,
				outdated: false,
				commentAt: 4_000,
				body: "Newest resolved comment",
			}),
			{
				id: 4,
				reviewId: "rev-1",
				kind: "workspace",
				status: "open",
				waitingOn: "reviewer",
				resolvedByRole: null,
				resolvedByLabel: null,
				resolvedAt: null,
				reopenedAt: null,
				pendingStatus: null,
				comments: [
					{
						id: "c-4",
						threadId: 4,
						role: "author",
						label: "claude",
						body: "Workspace reply",
						state: "submitted",
						submissionId: null,
						createdAt: 2_000,
						updatedAt: 2_000,
					},
				],
			},
		];

		const positions: Record<string, ThreadPosition> = {
			"1": { path: "a.ts", start: 10, end: 10, outdated: false },
			"2": { path: "b.ts", start: 20, end: 20, outdated: true },
			"3": { path: "c.ts", start: 5, end: 5, outdated: false },
		};

		const onSelectThread = vi.fn();
		const { container } = render(
			<ThreadPanel
				threads={threads}
				positions={positions}
				onSelectThread={onSelectThread}
			/>,
		);

		// Default sort: latest activity descending -> #3 (4000), #2 (3000), #4 (2000), #1 (1000).
		expect(renderedThreadIds(container)).toEqual([3, 2, 4, 1]);

		// Status filter: Open -> #2, #4, #1
		const statusSelect = screen.getByLabelText("Status");
		fireEvent.change(statusSelect, { target: { value: "open" } });
		expect(renderedThreadIds(container)).toEqual([2, 4, 1]);

		// Status filter: Resolved -> #3
		fireEvent.change(statusSelect, { target: { value: "resolved" } });
		expect(renderedThreadIds(container)).toEqual([3]);

		// Reset status to All, then filter by Waiting on -> Reviewer (#2, #4)
		fireEvent.change(statusSelect, { target: { value: "all" } });
		const waitingSelect = screen.getByLabelText("Waiting on");
		fireEvent.change(waitingSelect, { target: { value: "reviewer" } });
		expect(renderedThreadIds(container)).toEqual([2, 4]);

		// Waiting on -> Author (#1)
		fireEvent.change(waitingSelect, { target: { value: "author" } });
		expect(renderedThreadIds(container)).toEqual([1]);

		// Reset Waiting on -> All, then toggle Outdated only -> #2
		fireEvent.change(waitingSelect, { target: { value: "all" } });
		const outdatedCheckbox = screen.getByLabelText("Outdated only");
		fireEvent.click(outdatedCheckbox);
		expect(renderedThreadIds(container)).toEqual([2]);

		// Clicking #2 invokes onSelectThread with Thread #2
		fireEvent.click(screen.getByText("#2"));
		expect(onSelectThread).toHaveBeenCalledTimes(1);
		expect(onSelectThread).toHaveBeenCalledWith(threads[1]);
	});
});
