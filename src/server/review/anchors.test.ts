import { describe, expect, it } from "vitest";
import type { Anchor } from "../../shared/index.js";
import {
	ANCHOR_CONTEXT_LINES,
	type AnchorSource,
	relocateAnchors,
} from "./anchors.js";

/**
 * Builds a default working-tree `Anchor` that tests can override selectively.
 */
function makeAnchor(overrides: Partial<Anchor> = {}): Anchor {
	return {
		threadId: 1,
		side: "work",
		path: "src/app.ts",
		basePath: "src/app.ts",
		start: 4,
		end: 5,
		snapshot: ["const x = 1;", "const y = 2;"],
		contextBefore: ["// header", "function demo() {", "\t// setup"],
		contextAfter: ["\treturn x + y;", "}", "// footer"],
		curPath: "src/app.ts",
		curStart: 4,
		curEnd: 5,
		...overrides,
	};
}

/**
 * Builds an `AnchorSource` with sensible defaults for unit tests.
 */
function makeSource(
	files: Record<string, string | null>,
	options: {
		renames?: Record<string, string>;
		baseAvailable?: boolean;
	} = {},
): AnchorSource {
	return {
		renames: new Map(Object.entries(options.renames ?? {})),
		files: new Map(Object.entries(files)),
		baseAvailable: options.baseAvailable ?? true,
	};
}

describe("anchors [unit]", () => {
	it("defines ANCHOR_CONTEXT_LINES as 3", () => {
		// Setup: import shared anchor context constant.
		// Expect: equals 3 per T3 specification.
		expect(ANCHOR_CONTEXT_LINES).toBe(3);
	});

	describe("unchanged and line-shifted files", () => {
		it("keeps the same position when the file is unchanged", () => {
			// Setup: working-tree anchor on lines 4..5 of an unchanged file.
			// Expect: relocateAnchors returns curPath/curStart/curEnd unchanged with outdated: false.
			const content = [
				"// header",
				"function demo() {",
				"\t// setup",
				"const x = 1;",
				"const y = 2;",
				"\treturn x + y;",
				"}",
				"// footer",
			].join("\n");
			const anchor = makeAnchor();

			const result = relocateAnchors(
				[anchor],
				makeSource({ "src/app.ts": `${content}\n` }),
			);

			expect(result).toEqual([
				{
					threadId: 1,
					curPath: "src/app.ts",
					curStart: 4,
					curEnd: 5,
					outdated: false,
				},
			]);
		});

		it("shifts the anchor down when lines are inserted above it and up when lines are deleted", () => {
			// Setup: anchor originally on lines 4..5; first insert 3 lines above, then delete 2 lines above.
			// Expect: first relocation shifts down to 7..8; second shifts up by 2 from 7..8 to 5..6.
			const anchor = makeAnchor();
			const insertedContent = [
				"// extra 1",
				"// extra 2",
				"// extra 3",
				"// header",
				"function demo() {",
				"\t// setup",
				"const x = 1;",
				"const y = 2;",
				"\treturn x + y;",
				"}",
				"// footer",
			].join("\n");

			const shiftedDown = relocateAnchors(
				[anchor],
				makeSource({ "src/app.ts": insertedContent }),
			);

			expect(shiftedDown).toEqual([
				{
					threadId: 1,
					curPath: "src/app.ts",
					curStart: 7,
					curEnd: 8,
					outdated: false,
				},
			]);

			const deletedAboveContent = [
				"// extra 1",
				"// header",
				"function demo() {",
				"\t// setup",
				"const x = 1;",
				"const y = 2;",
				"\treturn x + y;",
				"}",
				"// footer",
			].join("\n");

			const shiftedUp = relocateAnchors(
				[{ ...anchor, curStart: 7, curEnd: 8 }],
				makeSource({ "src/app.ts": deletedAboveContent }),
			);

			expect(shiftedUp).toEqual([
				{
					threadId: 1,
					curPath: "src/app.ts",
					curStart: 5,
					curEnd: 6,
					outdated: false,
				},
			]);
		});
	});

	describe("duplicate snapshot disambiguation", () => {
		it("prefers the match whose surrounding context matches even if another match is nearer curStart", () => {
			// Setup: snapshot appears twice — near curStart (lines 2..3) with different context,
			// and further away (lines 9..10) with matching context.
			// Expect: the match at lines 9..10 wins because context takes precedence over distance.
			const content = [
				"// decoy before",
				"const target = true;",
				"return target;",
				"// decoy after",
				"// spacer 1",
				"// spacer 2",
				"// target before 1",
				"// target before 2",
				"const target = true;",
				"return target;",
				"// target after 1",
				"// target after 2",
			].join("\n");
			const anchor = makeAnchor({
				start: 2,
				end: 3,
				curStart: 2,
				curEnd: 3,
				snapshot: ["const target = true;", "return target;"],
				contextBefore: ["// target before 1", "// target before 2"],
				contextAfter: ["// target after 1", "// target after 2"],
			});

			const result = relocateAnchors(
				[anchor],
				makeSource({ "src/app.ts": content }),
			);

			expect(result).toEqual([
				{
					threadId: 1,
					curPath: "src/app.ts",
					curStart: 9,
					curEnd: 10,
					outdated: false,
				},
			]);
		});

		it("prefers partial context match over no context match", () => {
			// Setup: candidate 1 has 0 matching context lines; candidate 2 has 2 of 3 contextBefore lines matching.
			// Expect: candidate 2 wins based on higher context match score.
			const content = [
				"// decoy 1",
				"// decoy 2",
				"// decoy 3",
				"run();",
				"// decoy after",
				"// ctx a",
				"// ctx b (edited)",
				"// ctx c",
				"run();",
				"// unrelated after",
			].join("\n");
			const anchor = makeAnchor({
				start: 4,
				end: 4,
				curStart: 4,
				curEnd: 4,
				snapshot: ["run();"],
				contextBefore: ["// ctx a", "// ctx b", "// ctx c"],
				contextAfter: ["// ctx after"],
			});

			const result = relocateAnchors(
				[anchor],
				makeSource({ "src/app.ts": content }),
			);

			expect(result).toEqual([
				{
					threadId: 1,
					curPath: "src/app.ts",
					curStart: 9,
					curEnd: 9,
					outdated: false,
				},
			]);
		});

		it("picks the match nearest curStart when context matches both candidates identically", () => {
			// Setup: two identical blocks with identical context at lines 4..4 and lines 11..11; curStart is 10.
			// Expect: the second occurrence at line 11 wins because |11 - 10| < |4 - 10|.
			const block = ["// before", "ping();", "// after"];
			const content = [
				...block,
				"// sep 1",
				"// sep 2",
				"// sep 3",
				"// sep 4",
				...block,
			].join("\n");
			// Verify 1-based line numbers: block 1 ping() is line 2, block 2 ping() is line 9.
			const anchor = makeAnchor({
				start: 9,
				end: 9,
				curStart: 8,
				curEnd: 8,
				snapshot: ["ping();"],
				contextBefore: ["// before"],
				contextAfter: ["// after"],
			});

			const result = relocateAnchors(
				[anchor],
				makeSource({ "src/app.ts": content }),
			);

			expect(result).toEqual([
				{
					threadId: 1,
					curPath: "src/app.ts",
					curStart: 9,
					curEnd: 9,
					outdated: false,
				},
			]);
		});

		it("breaks equal-distance ties with identical context deterministically by picking the earlier line", () => {
			// Setup: matching blocks at lines 2 and 6, equidistant from curStart = 4 (distance 2 each).
			// Expect: earlier line (line 2) is chosen deterministically.
			const content = [
				"// before",
				"ping();",
				"// after",
				"// middle",
				"// before",
				"ping();",
				"// after",
			].join("\n");
			const anchor = makeAnchor({
				start: 4,
				end: 4,
				curStart: 4,
				curEnd: 4,
				snapshot: ["ping();"],
				contextBefore: ["// before"],
				contextAfter: ["// after"],
			});

			const result = relocateAnchors(
				[anchor],
				makeSource({ "src/app.ts": content }),
			);

			expect(result).toEqual([
				{
					threadId: 1,
					curPath: "src/app.ts",
					curStart: 2,
					curEnd: 2,
					outdated: false,
				},
			]);
		});
	});

	describe("outdated and recovery", () => {
		it("marks the Thread outdated while preserving last known position when lines are removed, then clears outdated when restored", () => {
			// Setup: anchor previously relocated to curPath="src/renamed.ts", curStart=20, curEnd=21.
			// First sync removes the snapshot lines; second sync restores them at lines 10..11.
			// Expect: first sync returns outdated: true with curPath/curStart/curEnd preserved;
			// second sync clears outdated: false and updates curStart/curEnd to 10..11.
			const anchor = makeAnchor({
				path: "src/app.ts",
				basePath: "src/app.ts",
				start: 4,
				end: 5,
				curPath: "src/renamed.ts",
				curStart: 20,
				curEnd: 21,
			});

			const removedSource = makeSource(
				{ "src/renamed.ts": "const different = true;\n" },
				{ renames: { "src/app.ts": "src/renamed.ts" } },
			);
			const outdatedResult = relocateAnchors([anchor], removedSource);

			expect(outdatedResult).toEqual([
				{
					threadId: 1,
					curPath: "src/renamed.ts",
					curStart: 20,
					curEnd: 21,
					outdated: true,
				},
			]);

			const restoredLines = [
				"// 1",
				"// 2",
				"// 3",
				"// 4",
				"// 5",
				"// 6",
				"// 7",
				"// 8",
				"// 9",
				"const x = 1;",
				"const y = 2;",
				"// 12",
			].join("\n");
			const restoredSource = makeSource(
				{ "src/renamed.ts": restoredLines },
				{ renames: { "src/app.ts": "src/renamed.ts" } },
			);
			const recoveredResult = relocateAnchors(
				[
					{
						...anchor,
						curPath: "src/renamed.ts",
						curStart: 20,
						curEnd: 21,
					},
				],
				restoredSource,
			);

			expect(recoveredResult).toEqual([
				{
					threadId: 1,
					curPath: "src/renamed.ts",
					curStart: 10,
					curEnd: 11,
					outdated: false,
				},
			]);
		});
	});

	describe("renames", () => {
		it("carries a working-tree Thread across a single rename (a -> b)", () => {
			// Setup: anchor created at a.ts; git rename map reports a.ts -> b.ts with lines shifted down by 1.
			// Expect: curPath updates to b.ts and line numbers shift to 5..6 with outdated: false.
			const anchor = makeAnchor({
				path: "a.ts",
				basePath: "a.ts",
				curPath: "a.ts",
			});
			const bContent = [
				"// inserted",
				"// header",
				"function demo() {",
				"\t// setup",
				"const x = 1;",
				"const y = 2;",
				"\treturn x + y;",
				"}",
			].join("\n");

			const result = relocateAnchors(
				[anchor],
				makeSource({ "b.ts": bContent }, { renames: { "a.ts": "b.ts" } }),
			);

			expect(result).toEqual([
				{
					threadId: 1,
					curPath: "b.ts",
					curStart: 5,
					curEnd: 6,
					outdated: false,
				},
			]);
		});

		it("carries a working-tree Thread across a chained rename (a -> b -> c reported by git as a -> c)", () => {
			// Setup: Thread created after first rename while file was at b.ts, recording basePath="a.ts".
			// Next sync sees rename a.ts -> c.ts.
			// Expect: relocation follows basePath ("a.ts") to "c.ts" with outdated: false.
			const anchor = makeAnchor({
				path: "b.ts",
				basePath: "a.ts",
				curPath: "b.ts",
				start: 2,
				end: 3,
				curStart: 2,
				curEnd: 3,
			});
			const cContent = ["// top", "const x = 1;", "const y = 2;"].join("\n");

			const result = relocateAnchors(
				[anchor],
				makeSource({ "c.ts": cContent }, { renames: { "a.ts": "c.ts" } }),
			);

			expect(result).toEqual([
				{
					threadId: 1,
					curPath: "c.ts",
					curStart: 2,
					curEnd: 3,
					outdated: false,
				},
			]);
		});

		it("recovers when a file rename is reverted back to its basePath (a -> b -> a)", () => {
			// Setup: Thread created on b.ts (with basePath="a.ts", curPath="b.ts"), then file moves back to a.ts
			// so git reports no renames.
			// Expect: anchor relocates back to curPath: "a.ts" with outdated: false.
			const anchor = makeAnchor({
				path: "b.ts",
				basePath: "a.ts",
				curPath: "b.ts",
				start: 1,
				end: 2,
				curStart: 1,
				curEnd: 2,
			});

			const result = relocateAnchors(
				[anchor],
				makeSource({ "a.ts": "const x = 1;\nconst y = 2;\n" }),
			);

			expect(result).toEqual([
				{
					threadId: 1,
					curPath: "a.ts",
					curStart: 1,
					curEnd: 2,
					outdated: false,
				},
			]);
		});

		it("marks a renamed brand-new file (basePath: null) as outdated while preserving last position", () => {
			// Setup: Thread created on new-file.ts (basePath: null), then moved to moved-file.ts.
			// Even if renames happens to contain an unrelated or matching entry, null basePath never follows renames.
			// Expect: outdated: true and last known curPath="new-file.ts", curStart=4, curEnd=5 preserved.
			const anchor = makeAnchor({
				path: "new-file.ts",
				basePath: null,
				curPath: "new-file.ts",
				start: 4,
				end: 5,
				curStart: 4,
				curEnd: 5,
			});

			const result = relocateAnchors(
				[anchor],
				makeSource(
					{ "moved-file.ts": "const x = 1;\nconst y = 2;\n" },
					{ renames: { "new-file.ts": "moved-file.ts" } },
				),
			);

			expect(result).toEqual([
				{
					threadId: 1,
					curPath: "new-file.ts",
					curStart: 4,
					curEnd: 5,
					outdated: true,
				},
			]);
		});

		it("marks the Thread outdated when the target file is missing or binary (null content)", () => {
			// Setup: two anchors whose resolved files are absent or null (binary) in source.files.
			// Expect: both become outdated: true and preserve curPath/curStart/curEnd.
			const missingAnchor = makeAnchor({
				threadId: 1,
				path: "deleted.ts",
				basePath: "deleted.ts",
				curPath: "deleted.ts",
				curStart: 8,
				curEnd: 9,
			});
			const binaryAnchor = makeAnchor({
				threadId: 2,
				path: "image.bin",
				basePath: "image.bin",
				curPath: "image.bin",
				curStart: 1,
				curEnd: 1,
				snapshot: ["binary"],
			});

			const result = relocateAnchors(
				[missingAnchor, binaryAnchor],
				makeSource({ "image.bin": null }),
			);

			expect(result).toEqual([
				{
					threadId: 1,
					curPath: "deleted.ts",
					curStart: 8,
					curEnd: 9,
					outdated: true,
				},
				{
					threadId: 2,
					curPath: "image.bin",
					curStart: 1,
					curEnd: 1,
					outdated: true,
				},
			]);
		});
	});

	describe("line endings", () => {
		it("ignores CRLF conversion in both snapshot matching and context disambiguation", () => {
			// Setup: file converted from LF to CRLF with two duplicate blocks disambiguated by CRLF context.
			// Expect: matches the block with matching context at exact 1-based lines and outdated: false.
			const crlfContent = [
				"// wrong before",
				"const x = 1;",
				"const y = 2;",
				"// wrong after",
				"// right before",
				"const x = 1;",
				"const y = 2;",
				"// right after",
			].join("\r\n");
			const anchor = makeAnchor({
				start: 2,
				end: 3,
				curStart: 2,
				curEnd: 3,
				contextBefore: ["// right before"],
				contextAfter: ["// right after"],
			});

			const result = relocateAnchors(
				[anchor],
				makeSource({ "src/app.ts": `${crlfContent}\r\n` }),
			);

			expect(result).toEqual([
				{
					threadId: 1,
					curPath: "src/app.ts",
					curStart: 6,
					curEnd: 7,
					outdated: false,
				},
			]);
		});

		it("matches a CRLF-captured snapshot against an LF file with or without trailing newline", () => {
			// Setup: anchor snapshot lines end with "\r"; files use LF without trailing newline and with trailing newline.
			// Expect: both match cleanly at lines 2..3 with outdated: false.
			const anchor = makeAnchor({
				start: 2,
				end: 3,
				curStart: 2,
				curEnd: 3,
				snapshot: ["const x = 1;\r", "const y = 2;\r"],
				contextBefore: ["// top\r"],
				contextAfter: [],
			});
			const lfNoEof = "// top\nconst x = 1;\nconst y = 2;";
			const lfWithEof = `${lfNoEof}\n`;

			expect(
				relocateAnchors([anchor], makeSource({ "src/app.ts": lfNoEof })),
			).toEqual([
				{
					threadId: 1,
					curPath: "src/app.ts",
					curStart: 2,
					curEnd: 3,
					outdated: false,
				},
			]);
			expect(
				relocateAnchors([anchor], makeSource({ "src/app.ts": lfWithEof })),
			).toEqual([
				{
					threadId: 1,
					curPath: "src/app.ts",
					curStart: 2,
					curEnd: 3,
					outdated: false,
				},
			]);
		});
	});

	describe("base-side anchors", () => {
		it("leaves base-side anchors unchanged when baseAvailable is true even if the working-tree file changed", () => {
			// Setup: base-side anchor on deleted lines 12..14 while working-tree file is renamed and missing old content.
			// Expect: curPath/curStart/curEnd stay at original path/start/end and outdated is false.
			const anchor = makeAnchor({
				threadId: 5,
				side: "base",
				path: "src/old.ts",
				basePath: "src/old.ts",
				start: 12,
				end: 14,
				curPath: "src/old.ts",
				curStart: 12,
				curEnd: 14,
			});

			const result = relocateAnchors(
				[anchor],
				makeSource(
					{ "src/new.ts": "completely different\n" },
					{ renames: { "src/old.ts": "src/new.ts" }, baseAvailable: true },
				),
			);

			expect(result).toEqual([
				{
					threadId: 5,
					curPath: "src/old.ts",
					curStart: 12,
					curEnd: 14,
					outdated: false,
				},
			]);
		});

		it("marks base-side anchors outdated when baseAvailable is false", () => {
			// Setup: base-side anchor with baseAvailable: false (e.g., Base pruned by git gc).
			// Expect: preserves original path/start/end and sets outdated: true.
			const anchor = makeAnchor({
				threadId: 6,
				side: "base",
				path: "src/old.ts",
				basePath: "src/old.ts",
				start: 3,
				end: 5,
				curPath: "src/old.ts",
				curStart: 3,
				curEnd: 5,
			});

			const result = relocateAnchors(
				[anchor],
				makeSource({}, { baseAvailable: false }),
			);

			expect(result).toEqual([
				{
					threadId: 6,
					curPath: "src/old.ts",
					curStart: 3,
					curEnd: 5,
					outdated: true,
				},
			]);
		});
	});

	describe("boundary cases", () => {
		it("handles anchors at the first line (BOF) and last line (EOF)", () => {
			// Setup: two anchors — one at line 1 with empty contextBefore, one at last line with empty contextAfter.
			// Expect: both relocate accurately when shifted inside the file.
			const bofAnchor = makeAnchor({
				threadId: 10,
				start: 1,
				end: 1,
				curStart: 1,
				curEnd: 1,
				snapshot: ["firstLine();"],
				contextBefore: [],
				contextAfter: ["secondLine();"],
			});
			const eofAnchor = makeAnchor({
				threadId: 11,
				start: 3,
				end: 3,
				curStart: 3,
				curEnd: 3,
				snapshot: ["lastLine();"],
				contextBefore: ["secondLine();"],
				contextAfter: [],
			});
			const content = [
				"// banner",
				"firstLine();",
				"secondLine();",
				"lastLine();",
			].join("\n");

			const result = relocateAnchors(
				[bofAnchor, eofAnchor],
				makeSource({ "src/app.ts": content }),
			);

			expect(result).toEqual([
				{
					threadId: 10,
					curPath: "src/app.ts",
					curStart: 2,
					curEnd: 2,
					outdated: false,
				},
				{
					threadId: 11,
					curPath: "src/app.ts",
					curStart: 4,
					curEnd: 4,
					outdated: false,
				},
			]);
		});

		it("matches blank-line anchors in non-empty files and rejects 0-byte empty files", () => {
			// Setup: blank-line snapshot [""] anchored after "a" and before "b".
			// Expect: matches the blank line at line 2 in "a\n\nb\n", and is outdated in a 0-byte empty file "".
			const blankAnchor = makeAnchor({
				threadId: 12,
				start: 2,
				end: 2,
				curStart: 2,
				curEnd: 2,
				snapshot: [""],
				contextBefore: ["a"],
				contextAfter: ["b"],
			});

			expect(
				relocateAnchors(
					[blankAnchor],
					makeSource({ "src/app.ts": "a\n\nb\n" }),
				),
			).toEqual([
				{
					threadId: 12,
					curPath: "src/app.ts",
					curStart: 2,
					curEnd: 2,
					outdated: false,
				},
			]);

			expect(
				relocateAnchors([blankAnchor], makeSource({ "src/app.ts": "" })),
			).toEqual([
				{
					threadId: 12,
					curPath: "src/app.ts",
					curStart: 2,
					curEnd: 2,
					outdated: true,
				},
			]);
		});

		it("distinguishes contextBefore: [''] from contextBefore: [] during disambiguation", () => {
			// Setup: two occurrences of "target();" — at line 1 (no preceding line) and at line 3
			// (preceded by a blank line ""). curStart is 1 (closer to line 1), while contextBefore is [""].
			// Expect: the match at line 3 wins because contextBefore: [""] matches line 2's blank line.
			const anchor = makeAnchor({
				threadId: 14,
				start: 1,
				end: 1,
				curStart: 1,
				curEnd: 1,
				snapshot: ["target();"],
				contextBefore: [""],
				contextAfter: [],
			});

			const result = relocateAnchors(
				[anchor],
				makeSource({ "src/app.ts": "target();\n\ntarget();\n" }),
			);

			expect(result).toEqual([
				{
					threadId: 14,
					curPath: "src/app.ts",
					curStart: 3,
					curEnd: 3,
					outdated: false,
				},
			]);
		});

		it("finds overlapping snapshot occurrences and disambiguates using context", () => {
			// Setup: file has three consecutive identical lines ["x", "x", "x"] followed by "end",
			// so snapshot ["x", "x"] matches at 1..2 and overlapping 2..3.
			// Context indicates it sits immediately before "end".
			// Expect: overlapping match at lines 2..3 wins over 1..2.
			const anchor = makeAnchor({
				threadId: 13,
				start: 1,
				end: 2,
				curStart: 1,
				curEnd: 2,
				snapshot: ["x", "x"],
				contextBefore: [],
				contextAfter: ["end"],
			});

			const result = relocateAnchors(
				[anchor],
				makeSource({ "src/app.ts": "x\nx\nx\nend\n" }),
			);

			expect(result).toEqual([
				{
					threadId: 13,
					curPath: "src/app.ts",
					curStart: 2,
					curEnd: 3,
					outdated: false,
				},
			]);
		});

		it("returns empty array for empty input and preserves input order across multiple anchors", () => {
			// Setup: empty anchor list, and a batch with three anchors (base, work, outdated) in arbitrary threadId order.
			// Expect: empty input returns []; multi-anchor batch returns relocations in the exact input order.
			expect(relocateAnchors([], makeSource({}))).toEqual([]);

			const a1 = makeAnchor({
				threadId: 30,
				side: "base",
				path: "z.ts",
				start: 1,
				end: 1,
				curPath: "z.ts",
				curStart: 1,
				curEnd: 1,
			});
			const a2 = makeAnchor({
				threadId: 10,
				side: "work",
				path: "src/app.ts",
				basePath: "src/app.ts",
				start: 1,
				end: 1,
				curStart: 1,
				curEnd: 1,
				snapshot: ["missing();"],
			});
			const a3 = makeAnchor({
				threadId: 20,
				side: "work",
				path: "src/app.ts",
				basePath: "src/app.ts",
				start: 1,
				end: 2,
				curStart: 1,
				curEnd: 2,
			});

			const result = relocateAnchors(
				[a1, a2, a3],
				makeSource({
					"src/app.ts": "// top\nconst x = 1;\nconst y = 2;\n",
				}),
			);

			expect(result).toEqual([
				{
					threadId: 30,
					curPath: "z.ts",
					curStart: 1,
					curEnd: 1,
					outdated: false,
				},
				{
					threadId: 10,
					curPath: "src/app.ts",
					curStart: 1,
					curEnd: 1,
					outdated: true,
				},
				{
					threadId: 20,
					curPath: "src/app.ts",
					curStart: 2,
					curEnd: 3,
					outdated: false,
				},
			]);
		});
	});
});
