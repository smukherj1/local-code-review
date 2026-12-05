import { describe, expect, it } from "vitest";
import {
	classifyPathCollapsedReason,
	countBufferLines,
	countNullSeparatedEntries,
	inspectCatFileBatchBlobs,
	parseNumstatBinaryPaths,
	parseRawDiffZ,
} from "./reviewability.js";

describe("VCS reviewability helpers [unit]", () => {
	it("parses --raw -z records including renames, submodules, and symlinks", () => {
		// Setup: synthetic --raw -z output containing modified, renamed, submodule, and symlink entries.
		// Expect: each entry's status, path, oldPath, and SHAs are extracted accurately.
		const shaA = "a".repeat(40);
		const shaB = "b".repeat(40);
		const zero = "0".repeat(40);
		const raw = Buffer.from(
			[
				`:100644 100644 ${shaA} ${shaB} M\0src/app.ts\0`,
				`:100644 100644 ${shaA} ${shaB} R100\0old name.ts\0new name.ts\0`,
				`:160000 160000 ${shaA} ${shaB} M\0libs/sub\0`,
				`:000000 120000 ${zero} ${shaB} A\0link.txt\0`,
			].join(""),
			"utf8",
		);

		const entries = parseRawDiffZ(raw);
		expect(entries).toEqual([
			{
				oldMode: "100644",
				newMode: "100644",
				oldSha: shaA,
				newSha: shaB,
				status: "modified",
				path: "src/app.ts",
			},
			{
				oldMode: "100644",
				newMode: "100644",
				oldSha: shaA,
				newSha: shaB,
				status: "renamed",
				path: "new name.ts",
				oldPath: "old name.ts",
			},
			{
				oldMode: "160000",
				newMode: "160000",
				oldSha: shaA,
				newSha: shaB,
				status: "submodule",
				path: "libs/sub",
			},
			{
				oldMode: "000000",
				newMode: "120000",
				oldSha: zero,
				newSha: shaB,
				status: "symlink",
				path: "link.txt",
			},
		]);
	});

	it("parses --numstat -z binary entries for both normal and renamed paths", () => {
		// Setup: numstat -z output with a text file, a binary file, a text rename, and a binary rename.
		// Expect: only the two binary current paths are returned.
		const raw = Buffer.from(
			[
				"3\t1\tsrc/a.ts\0",
				"-\t-\tassets/logo.png\0",
				"2\t0\t\0old.ts\0new.ts\0",
				"-\t-\t\0old.bin\0new.bin\0",
			].join(""),
			"utf8",
		);

		const binaryPaths = parseNumstatBinaryPaths(raw);
		expect([...binaryPaths].sort()).toEqual(["assets/logo.png", "new.bin"]);
	});

	it("classifies lockfiles and generated file patterns by path", () => {
		// Setup: representative lockfile, generated, and normal source paths.
		// Expect: lockfiles return "lockfile", generated patterns return "generated", and normal paths return null.
		expect(classifyPathCollapsedReason("package-lock.json")).toBe("lockfile");
		expect(classifyPathCollapsedReason("packages/web/bun.lock")).toBe(
			"lockfile",
		);
		expect(classifyPathCollapsedReason("Cargo.lock")).toBe("lockfile");
		expect(classifyPathCollapsedReason("dist/app.min.js")).toBe("generated");
		expect(classifyPathCollapsedReason("proto/service.pb.go")).toBe(
			"generated",
		);
		expect(classifyPathCollapsedReason("src/schema.generated.ts")).toBe(
			"generated",
		);
		expect(classifyPathCollapsedReason("src/app.ts")).toBeNull();
	});

	it("inspects binary and text blobs from raw git cat-file --batch buffers", () => {
		// Setup: a batch buffer containing one valid 3-line UTF-8 blob and one invalid UTF-8 blob.
		// Expect: the valid blob reports binary=false, lineCount=3; the invalid UTF-8 blob reports binary=true.
		const shaText = "1".repeat(40);
		const shaInvalid = "2".repeat(40);
		const textBytes = Buffer.from("one\ntwo\nthree\n", "utf8");
		const invalidBytes = Buffer.from([0xff, 0xfe, 0x61, 0x0a]);
		const batch = Buffer.concat([
			Buffer.from(`${shaText} blob ${textBytes.length}\n`, "utf8"),
			textBytes,
			Buffer.from("\n", "utf8"),
			Buffer.from(`${shaInvalid} blob ${invalidBytes.length}\n`, "utf8"),
			invalidBytes,
			Buffer.from("\n", "utf8"),
		]);

		const map = inspectCatFileBatchBlobs(batch);
		expect(map.get(shaText)).toEqual({ binary: false, lineCount: 3 });
		expect(map.get(shaInvalid)).toEqual({ binary: true, lineCount: 0 });
		expect(countBufferLines(Buffer.from("a\nb"))).toBe(2);
		expect(countBufferLines(Buffer.alloc(0))).toBe(0);
		expect(countNullSeparatedEntries(Buffer.from("a\0b\0c\0"))).toBe(3);
	});
});
