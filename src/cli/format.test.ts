import { describe, expect, it } from "vitest";
import type { AuthorThread, CommentDto } from "../shared/index.js";
import { formatPending, formatThread } from "./format.js";

/**
 * Helper constructing a submitted `CommentDto` for formatting unit tests.
 */
function makeComment(
	overrides: Partial<CommentDto> & Pick<CommentDto, "id" | "role" | "body">,
): CommentDto {
	return {
		threadId: 1,
		label: null,
		state: "submitted",
		submissionId: overrides.role === "reviewer" ? "sub-1" : null,
		createdAt: 1_000,
		updatedAt: 1_000,
		...overrides,
	};
}

describe("formatPending and formatThread [unit]", () => {
	it("formats each of the four empty reasons with a clear explanation", () => {
		// Setup: all four TodoEmptyReason variants returned by GET agent/pending.
		// Expect: each formats to a distinct, human/LLM-readable line ending with a newline.
		expect(formatPending({ kind: "empty", reason: "no-active-review" })).toBe(
			"No active Review in this Workspace.\n",
		);
		expect(formatPending({ kind: "empty", reason: "nothing-submitted" })).toBe(
			"Nothing has been Submitted yet in the active Review.\n",
		);
		expect(formatPending({ kind: "empty", reason: "all-resolved" })).toBe(
			"All Threads in the active Review are Resolved.\n",
		);
		expect(
			formatPending({ kind: "empty", reason: "all-waiting-on-reviewer" }),
		).toBe("All Open Threads are waiting on the Reviewer.\n");
	});

	it("formats a Workspace Thread, a Line Thread with line numbers, an Outdated Thread with snapshot, and fenced Markdown bodies", () => {
		// Setup: three pending Threads covering Workspace, Line (with context), Outdated (with snapshot),
		// and a Comment body containing a fenced TypeScript code block.
		// Expect: formatPending renders all three with ids, anchors, numbered code / Outdated snapshot,
		// and preserves the fenced Markdown block verbatim.
		const workspaceThread: AuthorThread = {
			id: 1,
			anchor: "workspace",
			outdated: false,
			code: null,
			status: "open",
			waitingOn: "author",
			comments: [
				makeComment({
					id: "c1",
					threadId: 1,
					role: "reviewer",
					body: "Please add a brief summary in the README:\n\n```ts\nconst ok = true;\n```",
				}),
			],
		};

		const lineThread: AuthorThread = {
			id: 2,
			anchor: { path: "src/foo.ts", side: "work", start: 10, end: 11 },
			outdated: false,
			code: {
				before: ["function greet(name: string) {"],
				lines: ["  const msg = name;", "  return msg;"],
				after: ["}"],
			},
			status: "open",
			waitingOn: "author",
			comments: [
				makeComment({
					id: "c2",
					threadId: 2,
					role: "reviewer",
					body: "Rename `msg` to `greeting`.",
				}),
				makeComment({
					id: "c3",
					threadId: 2,
					role: "author",
					label: "claude-code",
					body: "Working on it.",
				}),
				makeComment({
					id: "c4",
					threadId: 2,
					role: "reviewer",
					body: "Also trim whitespace.",
				}),
			],
		};

		const outdatedThread: AuthorThread = {
			id: 3,
			anchor: { path: "src/old.ts", side: "work", start: 5, end: 5 },
			outdated: true,
			code: {
				snapshot: ["const legacy = 42;"],
			},
			status: "open",
			waitingOn: "author",
			comments: [
				makeComment({
					id: "c5",
					threadId: 3,
					role: "reviewer",
					body: "Remove this constant.",
				}),
			],
		};

		const output = formatPending({
			kind: "items",
			threads: [workspaceThread, lineThread, outdatedThread],
		});

		// Workspace Thread header and verbatim fenced code block
		expect(output).toContain("Thread #1 [workspace] (open, waiting on author)");
		expect(output).toContain("```ts\nconst ok = true;\n```");

		// Line Thread header, aligned line numbers, `>` anchored markers, and author label
		expect(output).toContain(
			"Thread #2 [src/foo.ts:10-11] (open, waiting on author)",
		);
		expect(output).toContain("   9 | function greet(name: string) {");
		expect(output).toContain("> 10 |   const msg = name;");
		expect(output).toContain("> 11 |   return msg;");
		expect(output).toContain("  12 | }");
		expect(output).toContain("[author: claude-code]:\nWorking on it.");

		// Outdated Thread header, Outdated note, and original snapshot
		expect(output).toContain(
			"Thread #3 [src/old.ts:5] (open, waiting on author) [OUTDATED]",
		);
		expect(output).toContain("Outdated:");
		expect(output).toContain("  | const legacy = 42;");
	});

	it("tags Base-side Line Threads in formatThread", () => {
		// Setup: a Line Thread anchored to deleted lines on the Base side.
		// Expect: header includes `(base)` so the Author knows the anchor is on the Base side.
		const baseThread: AuthorThread = {
			id: 7,
			anchor: { path: "src/removed.ts", side: "base", start: 4, end: 4 },
			outdated: false,
			code: {
				before: [],
				lines: ["export const deleted = true;"],
				after: [],
			},
			status: "resolved",
			waitingOn: null,
			comments: [
				makeComment({
					id: "c7",
					threadId: 7,
					role: "reviewer",
					body: "Why was this removed?",
				}),
			],
		};

		const output = formatThread(baseThread);
		expect(output).toContain("Thread #7 [src/removed.ts:4 (base)] (resolved)");
		expect(output).toContain("> 4 | export const deleted = true;");
	});
});
