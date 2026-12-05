import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThreadDto } from "../../shared/index.js";
import { ThreadCard } from "./ThreadCard.js";

afterEach(() => {
	cleanup();
});

/** Builds a Line Thread fixture with configurable `outdated`, `status`, and `pendingStatus` flags. */
function makeLineThread(options?: {
	readonly outdated?: boolean;
	readonly status?: "open" | "resolved";
	readonly pendingStatus?: "resolve" | "reopen" | null;
	readonly includeDraftComment?: boolean;
	readonly resolvedByRole?: "reviewer" | "author" | null;
	readonly resolvedByLabel?: string | null;
	readonly resolvedAt?: number | null;
}): Extract<ThreadDto, { kind: "line" }> {
	const status = options?.status ?? "open";
	const includeDraft = options?.includeDraftComment ?? true;
	const comments: ThreadDto["comments"] = [
		{
			id: "c1",
			threadId: 7,
			role: "reviewer",
			label: null,
			body: "Check overflow here.",
			state: "submitted",
			submissionId: "sub-1",
			createdAt: 100,
			updatedAt: 100,
		},
	];
	if (includeDraft) {
		comments.push({
			id: "c2",
			threadId: 7,
			role: "reviewer",
			label: null,
			body: "Draft follow-up.",
			state: "draft",
			submissionId: null,
			createdAt: 200,
			updatedAt: 200,
		});
	}
	return {
		id: 7,
		reviewId: "rev-1",
		kind: "line",
		path: "src/calc.ts",
		basePath: "src/calc.ts",
		side: "work",
		start: 10,
		end: 11,
		snapshot: ["const total = a + b;", "return total;"],
		contextBefore: ["export function add(a: number, b: number) {"],
		contextAfter: ["}"],
		curPath: "src/calc.ts",
		curStart: 10,
		curEnd: 11,
		outdated: options?.outdated ?? false,
		status,
		waitingOn: status === "resolved" ? null : "author",
		resolvedByRole:
			options?.resolvedByRole !== undefined
				? options.resolvedByRole
				: status === "resolved"
					? "author"
					: null,
		resolvedByLabel:
			options?.resolvedByLabel !== undefined
				? options.resolvedByLabel
				: status === "resolved"
					? "agent"
					: null,
		resolvedAt:
			options?.resolvedAt !== undefined
				? options.resolvedAt
				: status === "resolved"
					? 1_700_000_000_000
					: null,
		reopenedAt: null,
		pendingStatus: options?.pendingStatus ?? null,
		comments,
	};
}

describe("ThreadCard [unit]", () => {
	it("shows the Outdated badge and original snapshot for an Outdated Thread while keeping status and controls", () => {
		// Setup: an Outdated Line Thread with a submitted Comment and a Draft follow-up.
		// Expect: the Outdated badge and original snapshot lines render, the Thread status
		// badge stays visible, and Draft edit/delete and reply controls remain enabled.
		const onReply = vi.fn();
		const onEditComment = vi.fn();
		const onDeleteComment = vi.fn();
		const thread = makeLineThread({ outdated: true, status: "open" });

		render(
			<ThreadCard
				thread={thread}
				rangeLabel="work L10–L11"
				onReply={onReply}
				onEditComment={onEditComment}
				onDeleteComment={onDeleteComment}
			/>,
		);

		expect(screen.getByTestId("outdated-badge").textContent).toBe("Outdated");
		const snapshotBox = screen.getByTestId("outdated-snapshot");
		expect(snapshotBox.textContent).toContain("const total = a + b;");
		expect(snapshotBox.textContent).toContain("return total;");

		// Status badge, waiting-on indicator, and Draft/reply controls remain active.
		expect(screen.getByText("open")).toBeTruthy();
		expect(screen.getByText("Waiting on author")).toBeTruthy();
		expect(
			(screen.getByRole("button", { name: "Edit" }) as HTMLButtonElement)
				.disabled,
		).toBe(false);
		expect(
			(screen.getByRole("button", { name: "Delete" }) as HTMLButtonElement)
				.disabled,
		).toBe(false);

		const replyInput = screen.getByLabelText("Reply to thread #7");
		fireEvent.change(replyInput, { target: { value: "Still relevant" } });
		fireEvent.click(screen.getByRole("button", { name: "Comment" }));
		expect(onReply).toHaveBeenCalledWith(7, "Still relevant");
	});

	it("omits the Outdated badge and snapshot box for a non-Outdated Thread or when outdated=false overrides", () => {
		// Setup: a non-Outdated Thread, then an Outdated Thread rendered with explicit `outdated={false}`
		// (matching newly created Thread pinning before Reload in DESIGN §7).
		// Expect: neither renders the Outdated badge or original snapshot box.
		const onReply = vi.fn();
		const onEditComment = vi.fn();
		const onDeleteComment = vi.fn();

		const { rerender } = render(
			<ThreadCard
				thread={makeLineThread({ outdated: false })}
				onReply={onReply}
				onEditComment={onEditComment}
				onDeleteComment={onDeleteComment}
			/>,
		);
		expect(screen.queryByTestId("outdated-badge")).toBeNull();
		expect(screen.queryByTestId("outdated-snapshot")).toBeNull();

		rerender(
			<ThreadCard
				thread={makeLineThread({ outdated: true })}
				outdated={false}
				onReply={onReply}
				onEditComment={onEditComment}
				onDeleteComment={onDeleteComment}
			/>,
		);
		expect(screen.queryByTestId("outdated-badge")).toBeNull();
		expect(screen.queryByTestId("outdated-snapshot")).toBeNull();
	});

	it("shows 'Will resolve on Submit' with Undo when a pending resolve is drafted", () => {
		// Setup: a submitted Open Thread with `pendingStatus: "resolve"`.
		// Expect: the pending status bar shows "Will resolve on Submit" with an Undo button
		// that invokes `onClearPendingStatus(7)`.
		const onClearPendingStatus = vi.fn();

		render(
			<ThreadCard
				thread={makeLineThread({
					status: "open",
					pendingStatus: "resolve",
					includeDraftComment: false,
				})}
				onReply={vi.fn()}
				onEditComment={vi.fn()}
				onDeleteComment={vi.fn()}
				onClearPendingStatus={onClearPendingStatus}
			/>,
		);

		const bar = screen.getByTestId("pending-status-bar");
		expect(bar.textContent).toContain("Will resolve on Submit");
		expect(screen.queryByTestId("reopen-no-comment-hint")).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "Undo" }));
		expect(onClearPendingStatus).toHaveBeenCalledWith(7);
	});

	it("shows the Author visibility hint when a reopen is drafted with no Comment, and hides it once a Draft Comment exists", () => {
		// Setup: a Resolved Thread with `pendingStatus: "reopen"` and no Reviewer Draft Comment.
		// Expect: "Will reopen on Submit", Undo, and the hint "the Author won't see this until you add a Comment" render.
		// When a Reviewer Draft Comment is added, the hint disappears.
		const { rerender } = render(
			<ThreadCard
				thread={makeLineThread({
					status: "resolved",
					pendingStatus: "reopen",
					includeDraftComment: false,
				})}
				onReply={vi.fn()}
				onEditComment={vi.fn()}
				onDeleteComment={vi.fn()}
			/>,
		);

		expect(screen.getByTestId("pending-status-bar").textContent).toContain(
			"Will reopen on Submit",
		);
		expect(screen.getByTestId("reopen-no-comment-hint").textContent).toContain(
			"the Author won't see this until you add a Comment",
		);

		rerender(
			<ThreadCard
				thread={makeLineThread({
					status: "resolved",
					pendingStatus: "reopen",
					includeDraftComment: true,
				})}
				onReply={vi.fn()}
				onEditComment={vi.fn()}
				onDeleteComment={vi.fn()}
			/>,
		);

		expect(screen.queryByTestId("reopen-no-comment-hint")).toBeNull();
	});

	it("shows who resolved a Resolved Thread and when, and offers Resolve/Reopen with or without a Comment", async () => {
		// Setup: a Resolved Thread resolved by agent "claude-code", then an Open Thread.
		// Expect: resolution metadata displays "Resolved by claude-code" with a timestamp,
		// and clicking Resolve / Comment and resolve invoke the expected callbacks.
		const onReply = vi.fn().mockResolvedValue(undefined);
		const onSetPendingStatus = vi.fn().mockResolvedValue(undefined);

		const { rerender } = render(
			<ThreadCard
				thread={makeLineThread({
					status: "resolved",
					resolvedByRole: "author",
					resolvedByLabel: "claude-code",
					resolvedAt: 1_700_000_000_000,
					includeDraftComment: false,
				})}
				onReply={onReply}
				onEditComment={vi.fn()}
				onDeleteComment={vi.fn()}
				onSetPendingStatus={onSetPendingStatus}
			/>,
		);

		const meta = screen.getByTestId("resolved-meta");
		expect(meta.textContent).toContain("Resolved by claude-code");
		expect(meta.querySelector("time")?.getAttribute("dateTime")).toBe(
			new Date(1_700_000_000_000).toISOString(),
		);

		fireEvent.click(screen.getByRole("button", { name: "Reopen" }));
		expect(onSetPendingStatus).toHaveBeenCalledWith(7, "reopen");

		rerender(
			<ThreadCard
				thread={makeLineThread({
					status: "open",
					includeDraftComment: false,
				})}
				onReply={onReply}
				onEditComment={vi.fn()}
				onDeleteComment={vi.fn()}
				onSetPendingStatus={onSetPendingStatus}
			/>,
		);

		const replyInput = screen.getByLabelText("Reply to thread #7");
		fireEvent.change(replyInput, { target: { value: "Looks good now." } });
		fireEvent.click(
			screen.getByRole("button", { name: "Comment and resolve" }),
		);
		await vi.waitFor(() => {
			expect(onReply).toHaveBeenCalledWith(7, "Looks good now.");
			expect(onSetPendingStatus).toHaveBeenCalledWith(7, "resolve");
		});
	});
});
