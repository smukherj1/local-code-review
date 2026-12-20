import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildFileUriDescriptor,
	buildGitUriDescriptor,
	classifyDocumentUri,
	parseGitUriQuery,
	resolveTargetUri,
	shouldRebindThread,
	toOneBasedLineRange,
	toRepoRelativePosixPath,
	toZeroBasedLineRange,
	type UriLike,
	uriKey,
} from "./mapping.js";

const REPO_ROOT = path.resolve("/workspace/repo");

/**
 * Helper constructing a `git:` URI matching VS Code's `toGitUri` format.
 */
function makeGitUri(
	relPath: string,
	ref: string,
	submoduleOf?: string,
): UriLike {
	const absPath = path.join(REPO_ROOT, ...relPath.split("/"));
	const payload =
		submoduleOf === undefined
			? { path: absPath, ref }
			: { path: absPath, ref, submoduleOf };
	return {
		scheme: "git",
		fsPath: absPath,
		query: JSON.stringify(payload),
	};
}

/**
 * Helper constructing a `file:` URI inside `REPO_ROOT`.
 */
function makeFileUri(relPath: string): UriLike {
	return {
		scheme: "file",
		fsPath: path.join(REPO_ROOT, ...relPath.split("/")),
		query: "",
	};
}

describe("toRepoRelativePosixPath", () => {
	it("normalizes files inside the repo and rejects outside or .git paths", () => {
		// Expect POSIX path inside repo.
		expect(
			toRepoRelativePosixPath(REPO_ROOT, path.join(REPO_ROOT, "src", "a.ts")),
		).toBe("src/a.ts");

		// Reject repo root itself, outside paths, and .git internals.
		expect(toRepoRelativePosixPath(REPO_ROOT, REPO_ROOT)).toBeNull();
		expect(
			toRepoRelativePosixPath(REPO_ROOT, path.resolve("/other/repo/a.ts")),
		).toBeNull();
		expect(
			toRepoRelativePosixPath(REPO_ROOT, path.join(REPO_ROOT, ".git", "HEAD")),
		).toBeNull();
	});
});

describe("parseGitUriQuery", () => {
	it("parses valid git URI queries and rejects malformed payloads", () => {
		// Valid standard query.
		expect(
			parseGitUriQuery(
				JSON.stringify({ path: "/workspace/repo/a.ts", ref: "~" }),
			),
		).toEqual({ path: "/workspace/repo/a.ts", ref: "~" });

		// Valid submodule query.
		expect(
			parseGitUriQuery(
				JSON.stringify({
					path: "/workspace/repo/sub/a.ts",
					ref: "HEAD",
					submoduleOf: "/workspace/repo/sub",
				}),
			),
		).toEqual({
			path: "/workspace/repo/sub/a.ts",
			ref: "HEAD",
			submoduleOf: "/workspace/repo/sub",
		});

		// Malformed or incomplete payloads return null.
		expect(parseGitUriQuery("")).toBeNull();
		expect(parseGitUriQuery("not-json")).toBeNull();
		expect(parseGitUriQuery(JSON.stringify({ path: "/a.ts" }))).toBeNull();
		expect(
			parseGitUriQuery(JSON.stringify({ path: "/a.ts", ref: 123 })),
		).toBeNull();
	});
});

describe("classifyDocumentUri", () => {
	it("classifies file: and supported git: URIs accurately (DESIGN §5.1)", () => {
		// Working-tree file -> after.
		expect(classifyDocumentUri(makeFileUri("src/auth.ts"), REPO_ROOT)).toEqual({
			path: "src/auth.ts",
			side: "after",
		});

		// Unstaged diff left pane (`~`) and staged/deleted diff left pane (`HEAD`) -> before.
		expect(
			classifyDocumentUri(makeGitUri("src/auth.ts", "~"), REPO_ROOT),
		).toEqual({ path: "src/auth.ts", side: "before" });
		expect(
			classifyDocumentUri(makeGitUri("src/auth.ts", "HEAD"), REPO_ROOT),
		).toEqual({ path: "src/auth.ts", side: "before" });

		// Staged index (`""`) -> after.
		expect(
			classifyDocumentUri(makeGitUri("src/auth.ts", ""), REPO_ROOT),
		).toEqual({ path: "src/auth.ts", side: "after" });
	});

	it("rejects submodules, commit SHAs, conflict stages, and unsupported schemes", () => {
		// Submodule query must be rejected.
		expect(
			classifyDocumentUri(
				makeGitUri("sub/a.ts", "HEAD", path.join(REPO_ROOT, "sub")),
				REPO_ROOT,
			),
		).toBeNull();

		// Commit SHAs and merge conflict stages are out of scope for v1.
		expect(
			classifyDocumentUri(
				makeGitUri("src/a.ts", "0123456789abcdef"),
				REPO_ROOT,
			),
		).toBeNull();
		expect(
			classifyDocumentUri(makeGitUri("src/a.ts", "~1"), REPO_ROOT),
		).toBeNull();
		expect(
			classifyDocumentUri(makeGitUri("src/a.ts", "~2"), REPO_ROOT),
		).toBeNull();
		expect(
			classifyDocumentUri(makeGitUri("src/a.ts", "~3"), REPO_ROOT),
		).toBeNull();

		// Unsupported scheme is rejected.
		expect(
			classifyDocumentUri(
				{ scheme: "untitled", fsPath: path.join(REPO_ROOT, "a.ts"), query: "" },
				REPO_ROOT,
			),
		).toBeNull();
	});
});

describe("buildGitUriDescriptor", () => {
	it("serializes query keys in exact { path, ref } order matching vscode.git", () => {
		const absPath = path.join(REPO_ROOT, "src", "auth.ts");
		expect(buildGitUriDescriptor(REPO_ROOT, "src/auth.ts", "HEAD")).toEqual({
			scheme: "git",
			fsPath: absPath,
			query: JSON.stringify({ path: absPath, ref: "HEAD" }),
		});
	});
});

describe("resolveTargetUri", () => {
	it("prefers open before-side git URIs and falls back based on working-tree existence", () => {
		// When HEAD is open (staged diff/rename), reuse that exact HEAD URI.
		const openHead = makeGitUri("src/a.ts", "HEAD");
		expect(
			resolveTargetUri(
				{ path: "src/a.ts", side: "before" },
				REPO_ROOT,
				[openHead],
				() => true,
			),
		).toEqual(openHead);

		// No open doc and working-tree file exists -> default to ref "~".
		expect(
			resolveTargetUri(
				{ path: "src/a.ts", side: "before" },
				REPO_ROOT,
				[],
				() => true,
			),
		).toEqual(buildGitUriDescriptor(REPO_ROOT, "src/a.ts", "~"));

		// No open doc and working-tree file deleted -> default to ref "HEAD".
		expect(
			resolveTargetUri(
				{ path: "src/deleted.ts", side: "before" },
				REPO_ROOT,
				[],
				() => false,
			),
		).toEqual(buildGitUriDescriptor(REPO_ROOT, "src/deleted.ts", "HEAD"));
	});

	it("prefers file: for after side unless only git: index URI is open", () => {
		const fileUri = makeFileUri("src/a.ts");
		const indexUri = makeGitUri("src/a.ts", "");

		// When only index doc is open (staged diff/addition), attach to index URI.
		expect(
			resolveTargetUri(
				{ path: "src/a.ts", side: "after" },
				REPO_ROOT,
				[indexUri],
				() => true,
			),
		).toEqual(indexUri);

		// When both file: and index URI are open, prefer file:.
		expect(
			resolveTargetUri(
				{ path: "src/a.ts", side: "after" },
				REPO_ROOT,
				[indexUri, fileUri],
				() => true,
			),
		).toEqual(buildFileUriDescriptor(REPO_ROOT, "src/a.ts"));

		// When neither is open, default to file:.
		expect(
			resolveTargetUri(
				{ path: "src/a.ts", side: "after" },
				REPO_ROOT,
				[],
				() => true,
			),
		).toEqual(buildFileUriDescriptor(REPO_ROOT, "src/a.ts"));
	});
});

describe("shouldRebindThread and line-range conversion", () => {
	it("rebinds only when opened URI matches path/side and differs in scheme or ref", () => {
		const comment = { path: "src/a.ts", side: "before" as const };
		const tildeUri = makeGitUri("src/a.ts", "~");
		const headUri = makeGitUri("src/a.ts", "HEAD");
		const afterFile = makeFileUri("src/a.ts");
		const otherBefore = makeGitUri("src/b.ts", "HEAD");

		expect(shouldRebindThread(comment, tildeUri, headUri, REPO_ROOT)).toBe(
			true,
		);
		expect(shouldRebindThread(comment, tildeUri, tildeUri, REPO_ROOT)).toBe(
			false,
		);
		expect(shouldRebindThread(comment, tildeUri, afterFile, REPO_ROOT)).toBe(
			false,
		);
		expect(shouldRebindThread(comment, tildeUri, otherBefore, REPO_ROOT)).toBe(
			false,
		);
		expect(uriKey(tildeUri)).not.toBe(uriKey(headUri));
	});

	it("converts inclusively between 0-based and 1-based line ranges", () => {
		const zeroBased = { startLine: 0, endLine: 4 };
		const oneBased = toOneBasedLineRange(zeroBased);
		expect(oneBased).toEqual({ startLine: 1, endLine: 5 });
		expect(toZeroBasedLineRange(oneBased)).toEqual(zeroBased);
	});
});
