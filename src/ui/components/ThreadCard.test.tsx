import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThreadDto } from "../../shared/index.js";
import { ThreadCard } from "./ThreadCard.js";

afterEach(() => {
	cleanup();
});

/** Builds a Line Thread fixture with configurable `outdated` and `status` flags. */
function makeLineThread(options?: {
	readonly outdated?: boolean;
	readonly status?: "open" | "resolved";
}): Extract<ThreadDto, { kind: "line" }> {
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
		status: options?.status ?? "open",
		waitingOn: options?.status === "resolved" ? null : "author",
		resolvedByRole: options?.status === "resolved" ? "author" : null,
		resolvedByLabel: options?.status === "resolved" ? "agent" : null,
		resolvedAt: options?.status === "resolved" ? 1000 : null,
		reopenedAt: null,
		pendingStatus: null,
		comments: [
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
			{
				id: "c2",
				threadId: 7,
				role: "reviewer",
				label: null,
				body: "Draft follow-up.",
				state: "draft",
				submissionId: null,
				createdAt: 200,
				updatedAt: 200,
			},
		],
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
		fireEvent.click(screen.getByRole("button", { name: "Reply" }));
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
});
