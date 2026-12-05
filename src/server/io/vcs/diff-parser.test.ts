import { describe, expect, it } from "vitest";
import { parseGitDiff } from "./diff-parser.js";

describe("parseGitDiff [unit]", () => {
	it("returns an empty array for an empty diff", () => {
		// Setup: pass an empty string representing no changes between Base and snapshot.
		// Expect: returns [] with no errors.
		expect(parseGitDiff("")).toEqual([]);
	});

	it("parses added, modified, deleted, and renamed files with multiple hunks and single-line headers", () => {
		// Setup: construct a multi-file unified diff containing an added file, a modified file with
		//   two hunks (including a single-line @@ header and section heading), a deleted file, and a renamed file.
		// Expect: each FileDiff carries the expected status, paths, oldPath, hunk coordinates, and line numbers.
		const rawDiff = [
			"diff --git a/src/added.ts b/src/added.ts",
			"new file mode 100644",
			"index 0000000..1111111",
			"--- /dev/null",
			"+++ b/src/added.ts",
			"@@ -0,0 +1,2 @@",
			"+export const a = 1;",
			"+export const b = 2;",
			"diff --git a/src/mod.ts b/src/mod.ts",
			"index 1111111..2222222 100644",
			"--- a/src/mod.ts",
			"+++ b/src/mod.ts",
			"@@ -1 +1 @@",
			"-old line",
			"+new line",
			"@@ -10,3 +10,3 @@ export function demo() {",
			" keep before",
			"-remove me",
			"+add me",
			" keep after",
			"diff --git a/src/gone.ts b/src/gone.ts",
			"deleted file mode 100644",
			"index 3333333..0000000",
			"--- a/src/gone.ts",
			"+++ /dev/null",
			"@@ -1 +0,0 @@",
			"-bye",
			"diff --git a/src/old-name.ts b/src/new-name.ts",
			"similarity index 90%",
			"rename from src/old-name.ts",
			"rename to src/new-name.ts",
			"index 4444444..5555555 100644",
			"--- a/src/old-name.ts",
			"+++ b/src/new-name.ts",
			"@@ -1,2 +1,2 @@",
			" same",
			"-before",
			"+after",
			"",
		].join("\n");

		expect(parseGitDiff(rawDiff)).toEqual([
			{
				path: "src/added.ts",
				status: "added",
				reviewable: { kind: "ok" },
				hunks: [
					{
						oldStart: 0,
						oldLines: 0,
						newStart: 1,
						newLines: 2,
						header: "",
						lines: [
							{ kind: "add", newNo: 1, text: "export const a = 1;" },
							{ kind: "add", newNo: 2, text: "export const b = 2;" },
						],
					},
				],
			},
			{
				path: "src/mod.ts",
				status: "modified",
				reviewable: { kind: "ok" },
				hunks: [
					{
						oldStart: 1,
						oldLines: 1,
						newStart: 1,
						newLines: 1,
						header: "",
						lines: [
							{ kind: "del", oldNo: 1, text: "old line" },
							{ kind: "add", newNo: 1, text: "new line" },
						],
					},
					{
						oldStart: 10,
						oldLines: 3,
						newStart: 10,
						newLines: 3,
						header: "export function demo() {",
						lines: [
							{ kind: "context", oldNo: 10, newNo: 10, text: "keep before" },
							{ kind: "del", oldNo: 11, text: "remove me" },
							{ kind: "add", newNo: 11, text: "add me" },
							{ kind: "context", oldNo: 12, newNo: 12, text: "keep after" },
						],
					},
				],
			},
			{
				path: "src/gone.ts",
				status: "deleted",
				reviewable: { kind: "ok" },
				hunks: [
					{
						oldStart: 1,
						oldLines: 1,
						newStart: 0,
						newLines: 0,
						header: "",
						lines: [{ kind: "del", oldNo: 1, text: "bye" }],
					},
				],
			},
			{
				path: "src/new-name.ts",
				oldPath: "src/old-name.ts",
				status: "renamed",
				reviewable: { kind: "ok" },
				hunks: [
					{
						oldStart: 1,
						oldLines: 2,
						newStart: 1,
						newLines: 2,
						header: "",
						lines: [
							{ kind: "context", oldNo: 1, newNo: 1, text: "same" },
							{ kind: "del", oldNo: 2, text: "before" },
							{ kind: "add", newNo: 2, text: "after" },
						],
					},
				],
			},
		]);
	});

	it("decodes C-quoted paths with UTF-8 octal sequences, escapes, and mixed quoted renames", () => {
		// Setup: include UTF-8 octal sequences ("caf\303\251.txt" -> "café.txt", emoji "\360\237\216\211"),
		//   escaped quotes/backslashes/tabs, and renames mixing quoted and unquoted paths.
		// Expect: all paths and oldPaths decode to clean UTF-8 strings without surrounding quotes or a/b prefixes.
		const rawDiff = [
			'diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"',
			"new file mode 100644",
			"index 0000000..1111111",
			"--- /dev/null",
			'+++ "b/caf\\303\\251.txt"',
			"@@ -0,0 +1 @@",
			"+espresso",
			'diff --git "a/quote\\"and\\\\slash\\t\\360\\237\\216\\211.txt" b/plain.txt',
			"similarity index 100%",
			'rename from "quote\\"and\\\\slash\\t\\360\\237\\216\\211.txt"',
			"rename to plain.txt",
			'diff --git a/plain name.txt "b/dir/na\\303\\257ve.txt"',
			"similarity index 100%",
			"rename from plain name.txt",
			'rename to "dir/na\\303\\257ve.txt"',
			"",
		].join("\n");

		expect(parseGitDiff(rawDiff)).toEqual([
			{
				path: "café.txt",
				status: "added",
				reviewable: { kind: "ok" },
				hunks: [
					{
						oldStart: 0,
						oldLines: 0,
						newStart: 1,
						newLines: 1,
						header: "",
						lines: [{ kind: "add", newNo: 1, text: "espresso" }],
					},
				],
			},
			{
				path: "plain.txt",
				oldPath: 'quote"and\\slash\t🎉.txt',
				status: "renamed",
				reviewable: { kind: "ok" },
				hunks: [],
			},
			{
				path: "dir/naïve.txt",
				oldPath: "plain name.txt",
				status: "renamed",
				reviewable: { kind: "ok" },
				hunks: [],
			},
		]);
	});

	it("handles unquoted paths with spaces, embedded ' b/' substrings, trailing header tabs, and unquoted non-ASCII", () => {
		// Setup: test unquoted paths with spaces (including git's trailing tab on "---"/"+++"),
		//   a path containing " b/" inside its name, and raw unquoted UTF-8 characters.
		// Expect: paths are parsed intact without truncation or lingering trailing tabs.
		const rawDiff = [
			"diff --git a/dir with spaces/foo b/bar.txt b/dir with spaces/foo b/bar.txt",
			"index 1111111..2222222 100644",
			"--- a/dir with spaces/foo b/bar.txt\t",
			"+++ b/dir with spaces/foo b/bar.txt\t",
			"@@ -1 +1 @@",
			"-one",
			"+two",
			"diff --git a/über/λ.ts b/über/λ.ts",
			"new file mode 100644",
			"index 0000000..3333333",
			"--- /dev/null",
			"+++ b/über/λ.ts",
			"@@ -0,0 +1 @@",
			"+export const λ = 1;",
			"",
		].join("\n");

		expect(parseGitDiff(rawDiff)).toEqual([
			{
				path: "dir with spaces/foo b/bar.txt",
				status: "modified",
				reviewable: { kind: "ok" },
				hunks: [
					{
						oldStart: 1,
						oldLines: 1,
						newStart: 1,
						newLines: 1,
						header: "",
						lines: [
							{ kind: "del", oldNo: 1, text: "one" },
							{ kind: "add", newNo: 1, text: "two" },
						],
					},
				],
			},
			{
				path: "über/λ.ts",
				status: "added",
				reviewable: { kind: "ok" },
				hunks: [
					{
						oldStart: 0,
						oldLines: 0,
						newStart: 1,
						newLines: 1,
						header: "",
						lines: [{ kind: "add", newNo: 1, text: "export const λ = 1;" }],
					},
				],
			},
		]);
	});

	it("attaches noNewline flags for '\\ No newline at end of file' both mid-hunk and after final line counts hit zero", () => {
		// Setup: test one hunk where "\\ No newline at end of file" appears after a deleted line (before "+"),
		//   another where it appears after the final "+" line (once remainingOld and remainingNew are 0),
		//   and another where it appears after a trailing context line.
		// Expect: noNewline: true is set on the exact preceding DiffLine without corrupting line numbers or adding spurious lines.
		const rawDiff = [
			"diff --git a/a.txt b/a.txt",
			"index 1111111..2222222 100644",
			"--- a/a.txt",
			"+++ b/a.txt",
			"@@ -1,2 +1,2 @@",
			" first",
			"-old no eol",
			"\\ No newline at end of file",
			"+new with eol",
			"diff --git a/b.txt b/b.txt",
			"index 1111111..2222222 100644",
			"--- a/b.txt",
			"+++ b/b.txt",
			"@@ -1 +1 @@",
			"-old with eol",
			"+new no eol",
			"\\ No newline at end of file",
			"diff --git a/c.txt b/c.txt",
			"index 1111111..2222222 100644",
			"--- a/c.txt",
			"+++ b/c.txt",
			"@@ -1,2 +1,2 @@",
			"-old",
			"+new",
			" tail",
			"\\ No newline at end of file",
			"",
		].join("\n");

		expect(parseGitDiff(rawDiff)).toEqual([
			{
				path: "a.txt",
				status: "modified",
				reviewable: { kind: "ok" },
				hunks: [
					{
						oldStart: 1,
						oldLines: 2,
						newStart: 1,
						newLines: 2,
						header: "",
						lines: [
							{ kind: "context", oldNo: 1, newNo: 1, text: "first" },
							{ kind: "del", oldNo: 2, text: "old no eol", noNewline: true },
							{ kind: "add", newNo: 2, text: "new with eol" },
						],
					},
				],
			},
			{
				path: "b.txt",
				status: "modified",
				reviewable: { kind: "ok" },
				hunks: [
					{
						oldStart: 1,
						oldLines: 1,
						newStart: 1,
						newLines: 1,
						header: "",
						lines: [
							{ kind: "del", oldNo: 1, text: "old with eol" },
							{ kind: "add", newNo: 1, text: "new no eol", noNewline: true },
						],
					},
				],
			},
			{
				path: "c.txt",
				status: "modified",
				reviewable: { kind: "ok" },
				hunks: [
					{
						oldStart: 1,
						oldLines: 2,
						newStart: 1,
						newLines: 2,
						header: "",
						lines: [
							{ kind: "del", oldNo: 1, text: "old" },
							{ kind: "add", newNo: 1, text: "new" },
							{
								kind: "context",
								oldNo: 2,
								newNo: 2,
								text: "tail",
								noNewline: true,
							},
						],
					},
				],
			},
		]);
	});

	it("returns empty hunk lists for mode-only changes, empty files, and binary diff notices", () => {
		// Setup: pass a mode-only change, a zero-byte newly added file, and a binary file notice.
		// Expect: all three produce FileDiff objects with hunks: [] and accurate status.
		const rawDiff = [
			"diff --git a/bin/run.sh b/bin/run.sh",
			"old mode 100644",
			"new mode 100755",
			"diff --git a/empty.txt b/empty.txt",
			"new file mode 100644",
			"index 0000000..e69de29",
			"diff --git a/logo.png b/logo.png",
			"new file mode 100644",
			"index 0000000..abcdef1",
			"Binary files /dev/null and b/logo.png differ",
			"",
		].join("\n");

		expect(parseGitDiff(rawDiff)).toEqual([
			{
				path: "bin/run.sh",
				status: "modified",
				reviewable: { kind: "ok" },
				hunks: [],
			},
			{
				path: "empty.txt",
				status: "added",
				reviewable: { kind: "ok" },
				hunks: [],
			},
			{
				path: "logo.png",
				status: "added",
				reviewable: { kind: "binary" },
				hunks: [],
			},
		]);
	});

	it("keeps diff-like content inside hunks and preserves CRLF line content", () => {
		// Setup: include added/deleted lines starting with 'diff --git' and '@@', plus a hunk line ending in \r.
		// Expect: hunk line counting keeps those lines inside the hunk and retains the content's \r.
		const rawDiff = [
			"diff --git a/sample.patch b/sample.patch",
			"index 1111111..2222222 100644",
			"--- a/sample.patch",
			"+++ b/sample.patch",
			"@@ -1,2 +1,3 @@",
			"-@@ -1 +1 @@",
			"+diff --git a/fake b/fake",
			"+@@ -2 +2 @@",
			" crlf line\r",
			"",
		].join("\n");

		expect(parseGitDiff(rawDiff)).toEqual([
			{
				path: "sample.patch",
				status: "modified",
				reviewable: { kind: "ok" },
				hunks: [
					{
						oldStart: 1,
						oldLines: 2,
						newStart: 1,
						newLines: 3,
						header: "",
						lines: [
							{ kind: "del", oldNo: 1, text: "@@ -1 +1 @@" },
							{ kind: "add", newNo: 1, text: "diff --git a/fake b/fake" },
							{ kind: "add", newNo: 2, text: "@@ -2 +2 @@" },
							{ kind: "context", oldNo: 2, newNo: 3, text: "crlf line\r" },
						],
					},
				],
			},
		]);
	});

	it("parses submodule pointer changes (mode 160000) and symlink target changes (mode 120000)", () => {
		// Setup: a unified diff containing a modified submodule (mode 160000), a newly added
		//   submodule, and a modified symlink (mode 120000).
		// Expect: submodules get status "submodule" with `Subproject <old>→<new>` metadata,
		//   and symlinks get status "symlink" with their target text diff hunks preserved.
		const rawDiff = [
			"diff --git a/deps/sub b/deps/sub",
			"index a1b2c3d..e4f5a6b 160000",
			"--- a/deps/sub",
			"+++ b/deps/sub",
			"@@ -1 +1 @@",
			"-Subproject commit a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
			"+Subproject commit e4f5a6b7c8d90123456789abcdef0123456789ab",
			"diff --git a/deps/new-sub b/deps/new-sub",
			"new file mode 160000",
			"index 0000000..1122334",
			"--- /dev/null",
			"+++ b/deps/new-sub",
			"@@ -0,0 +1 @@",
			"+Subproject commit 11223344556677889900aabbccddeeff00112233",
			"diff --git a/current b/current",
			"index 1111111..2222222 120000",
			"--- a/current",
			"+++ b/current",
			"@@ -1 +1 @@",
			"-target-a.txt",
			"\\ No newline at end of file",
			"+target-b.txt",
			"\\ No newline at end of file",
			"",
		].join("\n");

		const parsed = parseGitDiff(rawDiff);
		expect(parsed).toHaveLength(3);
		expect(parsed[0]).toMatchObject({
			path: "deps/sub",
			status: "submodule",
			submodule: {
				oldSha: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
				newSha: "e4f5a6b7c8d90123456789abcdef0123456789ab",
				summary: "Subproject a1b2c3d→e4f5a6b",
			},
		});
		expect(parsed[1]).toMatchObject({
			path: "deps/new-sub",
			status: "submodule",
			submodule: {
				oldSha: null,
				newSha: "11223344556677889900aabbccddeeff00112233",
				summary: "Subproject (none)→1122334",
			},
		});
		expect(parsed[2]).toEqual({
			path: "current",
			status: "symlink",
			reviewable: { kind: "ok" },
			hunks: [
				{
					oldStart: 1,
					oldLines: 1,
					newStart: 1,
					newLines: 1,
					header: "",
					lines: [
						{ kind: "del", oldNo: 1, text: "target-a.txt", noNewline: true },
						{ kind: "add", newNo: 1, text: "target-b.txt", noNewline: true },
					],
				},
			],
		});
	});
});
