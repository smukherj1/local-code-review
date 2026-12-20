import { describe, expect, it } from "vitest";
import type { ReviewComment } from "../store/index.js";
import {
	type ActiveThreadSnapshot,
	computeReconcilePlan,
} from "./reconcile.js";

/**
 * Helper building a `ReviewComment` with defaults for concise test cases.
 */
function makeComment(
	overrides: Partial<ReviewComment> & { id: number },
): ReviewComment {
	return {
		path: "src/a.ts",
		side: "after",
		startLine: 1,
		endLine: 1,
		body: "note",
		status: "open",
		...overrides,
	};
}

describe("computeReconcilePlan", () => {
	it("produces an empty plan when active threads already match disk state", () => {
		// Setup: one identical comment on disk and in active threads with matching URI key.
		const c1 = makeComment({ id: 1 });
		const desiredUriKeys = new Map([[1, "file\0/repo/src/a.ts\0"]]);
		const active = new Map<number, ActiveThreadSnapshot>([
			[1, { id: 1, uriKey: "file\0/repo/src/a.ts\0", comment: c1 }],
		]);

		// Expect no operations so reconciliation is idempotent and flicker-free.
		expect(computeReconcilePlan([c1], desiredUriKeys, active)).toEqual({
			create: [],
			update: [],
			recreate: [],
			remove: [],
		});
	});

	it("partitions create, update, recreate, and remove operations", () => {
		// Setup:
		// - #1 unchanged
		// - #2 status changed to resolved (same URI -> update)
		// - #3 URI changed from ref "~" to ref "HEAD" (recreate)
		// - #4 removed on disk (remove)
		// - #5 newly added on disk (create)
		const c1 = makeComment({ id: 1 });
		const c2Old = makeComment({ id: 2, status: "open" });
		const c2New = makeComment({ id: 2, status: "resolved" });
		const c3 = makeComment({ id: 3, side: "before" });
		const c4Old = makeComment({ id: 4 });
		const c5New = makeComment({ id: 5, body: "new comment" });

		const desiredUriKeys = new Map([
			[1, "file\0/repo/src/a.ts\0"],
			[2, "file\0/repo/src/a.ts\0"],
			[3, "git\0/repo/src/a.ts\0HEAD"],
			[5, "file\0/repo/src/a.ts\0"],
		]);

		const active = new Map<number, ActiveThreadSnapshot>([
			[1, { id: 1, uriKey: "file\0/repo/src/a.ts\0", comment: c1 }],
			[2, { id: 2, uriKey: "file\0/repo/src/a.ts\0", comment: c2Old }],
			[3, { id: 3, uriKey: "git\0/repo/src/a.ts\0~", comment: c3 }],
			[4, { id: 4, uriKey: "file\0/repo/src/a.ts\0", comment: c4Old }],
		]);

		const plan = computeReconcilePlan(
			[c1, c2New, c3, c5New],
			desiredUriKeys,
			active,
		);

		expect(plan.create).toEqual([c5New]);
		expect(plan.update).toEqual([c2New]);
		expect(plan.recreate).toEqual([c3]);
		expect(plan.remove).toEqual([4]);
	});
});
