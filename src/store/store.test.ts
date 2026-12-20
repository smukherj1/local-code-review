import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { assertRepoUntouched, makeRepo } from "../../tests/helpers/git-repo.js";
import {
	addComment,
	clearComments,
	createEmptyStore,
	deleteComment,
	editComment,
	parseCommentStore,
	readComments,
	reopenComment,
	resolveComments,
	resolveWorkspace,
	StoreError,
} from "./index.js";

const tempDirsToClean: string[] = [];

afterEach(async () => {
	while (tempDirsToClean.length > 0) {
		const dir = tempDirsToClean.pop();
		if (dir !== undefined) {
			await rm(dir, { recursive: true, force: true });
		}
	}
});

/**
 * Helper creating a temporary repository registered for cleanup after each test.
 */
async function createTrackedRepo() {
	const repo = await makeRepo({
		commits: [{ message: "initial", files: { "src/a.ts": "line1\nline2\n" } }],
	});
	tempDirsToClean.push(repo.dir);
	return repo;
}

describe("resolveWorkspace", () => {
	it("resolves repo root, git dir, and store path from the root and subdirectories", async () => {
		// Setup: a git repository with a nested directory.
		const repo = await createTrackedRepo();
		const nested = path.join(repo.dir, "src");

		// Call from both root and subdirectory; expect identical absolute paths.
		const fromRoot = await resolveWorkspace(repo.dir);
		const fromNested = await resolveWorkspace(nested);

		expect(fromRoot).toEqual({
			repoRoot: repo.dir,
			gitDir: repo.gitDir,
			lcrDir: path.join(repo.gitDir, "lcr"),
			storeFile: path.join(repo.gitDir, "lcr", "comments.json"),
		});
		expect(fromNested).toEqual(fromRoot);
	});

	it("isolates linked git worktrees under .git/worktrees/<name>", async () => {
		// Setup: a repo with an initial commit and a linked worktree created in a sibling temp dir.
		const repo = await createTrackedRepo();
		const worktreeParent = await mkdtemp(path.join(tmpdir(), "lcr-wt-"));
		tempDirsToClean.push(worktreeParent);
		const worktreeDir = path.join(worktreeParent, "feature");
		await repo.git(["worktree", "add", "-b", "feature", worktreeDir]);

		// Call resolveWorkspace in both working trees; expect separate store files.
		const mainWs = await resolveWorkspace(repo.dir);
		const wtWs = await resolveWorkspace(worktreeDir);

		expect(wtWs.gitDir).not.toBe(mainWs.gitDir);
		expect(wtWs.gitDir).toContain(path.join(".git", "worktrees", "feature"));
		expect(wtWs.storeFile).not.toBe(mainWs.storeFile);
	});

	it("throws StoreError(not-git-repo) outside a git working tree", async () => {
		// Setup: a plain temporary directory that is not initialized as a git repo.
		const nonGitDir = await mkdtemp(path.join(tmpdir(), "lcr-nogit-"));
		tempDirsToClean.push(nonGitDir);

		// Expect resolveWorkspace to reject with code "not-git-repo".
		await expect(resolveWorkspace(nonGitDir)).rejects.toMatchObject({
			name: "StoreError",
			code: "not-git-repo",
		});
	});
});

describe("store lifecycle and atomic writes", () => {
	it("returns an empty store when comments.json does not exist", async () => {
		// Setup: fresh repo with no lcr directory created yet.
		const repo = await createTrackedRepo();
		const ws = await resolveWorkspace(repo.dir);

		// Expect default empty store without creating files on disk.
		const data = await readComments(ws.storeFile);
		expect(data).toEqual(createEmptyStore());
	});

	it("supports add, edit, resolve, reopen, delete, and clear without touching git state (C1)", async () => {
		// Setup: fresh git repo.
		const repo = await createTrackedRepo();
		const ws = await resolveWorkspace(repo.dir);

		// Execute full comment lifecycle while asserting git index, refs, and objects stay untouched.
		await assertRepoUntouched(repo, async () => {
			const c1 = await addComment(ws.storeFile, {
				path: "src/a.ts",
				side: "after",
				startLine: 1,
				endLine: 2,
				body: "Check this.",
			});
			const c2 = await addComment(ws.storeFile, {
				path: "src/a.ts",
				side: "before",
				startLine: 1,
				endLine: 1,
				body: "Why removed?",
			});
			expect(c1.id).toBe(1);
			expect(c2.id).toBe(2);

			const edited = await editComment(ws.storeFile, c1.id, "Updated note.");
			expect(edited.body).toBe("Updated note.");

			const resolved = await resolveComments(ws.storeFile, [c1.id]);
			expect(resolved[0]?.status).toBe("resolved");

			// Resolving again is idempotent.
			const resolvedAgain = await resolveComments(ws.storeFile, [c1.id]);
			expect(resolvedAgain[0]?.status).toBe("resolved");

			// Clear resolved only; open comment #2 remains and nextId is NOT reset.
			const removedResolved = await clearComments(ws.storeFile, {
				resolvedOnly: true,
			});
			expect(removedResolved).toBe(1);
			const afterPartialClear = await readComments(ws.storeFile);
			expect(afterPartialClear.comments.map((c) => c.id)).toEqual([2]);
			expect(afterPartialClear.nextId).toBe(3);

			// Resolve then reopen comment #2.
			await resolveComments(ws.storeFile, [2]);
			const reopened = await reopenComment(ws.storeFile, 2);
			expect(reopened.status).toBe("open");

			// Clear all resets nextId back to 1.
			const removedAll = await clearComments(ws.storeFile);
			expect(removedAll).toBe(1);
			const afterClearAll = await readComments(ws.storeFile);
			expect(afterClearAll).toEqual({ version: 1, nextId: 1, comments: [] });

			// Add and delete a single comment.
			const c3 = await addComment(ws.storeFile, {
				path: "src/a.ts",
				side: "after",
				startLine: 2,
				endLine: 2,
				body: "Temp note.",
			});
			expect(c3.id).toBe(1);
			await deleteComment(ws.storeFile, c3.id);
			const afterDelete = await readComments(ws.storeFile);
			expect(afterDelete.comments).toEqual([]);
			expect(afterDelete.nextId).toBe(2);
		});

		// Verify no leftover temp files remain in <git-dir>/lcr/.
		const entries = await readdir(ws.lcrDir);
		expect(entries).toEqual(["comments.json"]);
	});

	it("does not partially update comments when resolveComments receives an unknown id", async () => {
		// Setup: store with a single open comment (#1).
		const repo = await createTrackedRepo();
		const ws = await resolveWorkspace(repo.dir);
		await addComment(ws.storeFile, {
			path: "src/a.ts",
			side: "after",
			startLine: 1,
			endLine: 1,
			body: "Open note.",
		});

		// Call resolveComments with one valid id and one missing id; expect error and unchanged file.
		await expect(resolveComments(ws.storeFile, [1, 99])).rejects.toMatchObject({
			name: "StoreError",
			code: "unknown-comment-id",
		});

		const after = await readComments(ws.storeFile);
		expect(after.comments[0]?.status).toBe("open");
	});
});

describe("schema validation", () => {
	it.each([
		["malformed JSON", "{not-json"],
		[
			"unknown version",
			JSON.stringify({ version: 2, nextId: 1, comments: [] }),
		],
		[
			"duplicate ids",
			JSON.stringify({
				version: 1,
				nextId: 3,
				comments: [
					{
						id: 1,
						path: "a.ts",
						side: "after",
						startLine: 1,
						endLine: 1,
						body: "a",
						status: "open",
					},
					{
						id: 1,
						path: "b.ts",
						side: "after",
						startLine: 1,
						endLine: 1,
						body: "b",
						status: "open",
					},
				],
			}),
		],
		[
			"nextId <= max id",
			JSON.stringify({
				version: 1,
				nextId: 2,
				comments: [
					{
						id: 2,
						path: "a.ts",
						side: "after",
						startLine: 1,
						endLine: 1,
						body: "a",
						status: "open",
					},
				],
			}),
		],
		[
			"startLine > endLine",
			JSON.stringify({
				version: 1,
				nextId: 2,
				comments: [
					{
						id: 1,
						path: "a.ts",
						side: "after",
						startLine: 5,
						endLine: 3,
						body: "a",
						status: "open",
					},
				],
			}),
		],
		[
			"non-POSIX path",
			JSON.stringify({
				version: 1,
				nextId: 2,
				comments: [
					{
						id: 1,
						path: "src\\a.ts",
						side: "after",
						startLine: 1,
						endLine: 1,
						body: "a",
						status: "open",
					},
				],
			}),
		],
	])("rejects %s with StoreError(invalid-store)", (_label, raw) => {
		// Expect parseCommentStore to throw StoreError with code "invalid-store".
		expect(() => parseCommentStore(raw, "/tmp/comments.json")).toThrow(
			StoreError,
		);
		try {
			parseCommentStore(raw, "/tmp/comments.json");
		} catch (error) {
			expect((error as StoreError).code).toBe("invalid-store");
		}
	});

	it("never silently overwrites a corrupt comments.json file", async () => {
		// Setup: write corrupt JSON directly to <git-dir>/lcr/comments.json.
		const repo = await createTrackedRepo();
		const ws = await resolveWorkspace(repo.dir);
		const corrupt = '{"version": 99}';
		await addComment(ws.storeFile, {
			path: "src/a.ts",
			side: "after",
			startLine: 1,
			endLine: 1,
			body: "seed",
		});
		await writeFile(ws.storeFile, corrupt, "utf8");

		// Expect write attempt to fail without replacing the corrupt file content.
		await expect(
			addComment(ws.storeFile, {
				path: "src/a.ts",
				side: "after",
				startLine: 1,
				endLine: 1,
				body: "new",
			}),
		).rejects.toMatchObject({ code: "invalid-store" });

		expect(await readFile(ws.storeFile, "utf8")).toBe(corrupt);
	});
});
