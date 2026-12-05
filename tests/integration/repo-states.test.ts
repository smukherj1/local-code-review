import { mkdtemp, rm, symlink, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/server/http/index.js";
import {
	createGitVcs,
	resolveWorkspace,
	workspaceDataDir,
} from "../../src/server/io/vcs/index.js";
import {
	createEventBus,
	createReviewService,
} from "../../src/server/services/index.js";
import { openStore, type Store } from "../../src/server/storage/index.js";
import type { DiffResponse } from "../../src/shared/index.js";
import {
	assertRepoUntouched,
	makeRepo,
	type RepoHandle,
} from "../helpers/git-repo.js";

/** Known empty tree SHA for SHA-256 repositories (`git hash-object -t tree /dev/null`). */
const EMPTY_SHA256_TREE =
	"6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321";

const TEST_PORT = 43210;
const TEST_TOKEN = "repo-states-test-token";

const tempDirs: string[] = [];
const repos: RepoHandle[] = [];
const stores: Store[] = [];

async function makeTempDir(prefix: string): Promise<string> {
	const dir = await mkdtemp(path.join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function trackRepo(repo: RepoHandle): RepoHandle {
	repos.push(repo);
	return repo;
}

afterEach(async () => {
	for (const store of stores.splice(0)) {
		store.close();
	}
	await Promise.all(repos.splice(0).map((repo) => repo.cleanup()));
	await Promise.all(
		tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

/** Sends an authenticated Reviewer request against an in-process Hono app. */
function uiRequest(
	app: ReturnType<typeof createApp>,
	urlPath: string,
	init: { method?: string; body?: unknown } = {},
): Promise<Response> | Response {
	const method = init.method ?? "GET";
	const headers: Record<string, string> = {
		host: `127.0.0.1:${TEST_PORT}`,
		cookie: `lcr_${TEST_PORT}=${TEST_TOKEN}`,
	};
	if (method !== "GET") {
		headers.origin = `http://127.0.0.1:${TEST_PORT}`;
	}
	if (init.body !== undefined) {
		headers["content-type"] = "application/json";
	}
	return app.request(urlPath, {
		method,
		headers,
		body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
	});
}

describe("M13 repository states [integration]", () => {
	it("supports SHA-256 repositories for both empty-repo Base and committed sync", async () => {
		// Setup: a SHA-256 git repository with zero commits first, then with a commit and a local edit.
		// Expect: currentBase returns the 64-char SHA-256 empty tree before the first commit and the
		//   64-char HEAD SHA after committing; sync succeeds in both states without touching .git.
		const repo = trackRepo(await makeRepo({ objectFormat: "sha256" }));
		const dataDir = await makeTempDir("lcr-sha256-data-");

		await assertRepoUntouched(repo, async () => {
			const workspace = await resolveWorkspace(repo.dir);
			const vcs = await createGitVcs(workspace, dataDir);

			const emptyBase = await vcs.currentBase();
			expect(emptyBase).toBe(EMPTY_SHA256_TREE);
			expect(emptyBase).toHaveLength(64);

			await repo.writeFile("hello.ts", "export const v = 1;\n");
			const emptyRepoDiff = await vcs.sync(emptyBase);
			expect(emptyRepoDiff.snapshot).toHaveLength(64);
			expect(emptyRepoDiff.conflicts).toEqual([]);
			expect(emptyRepoDiff.diff.kind).toBe("ok");
			if (emptyRepoDiff.diff.kind !== "ok") {
				throw new Error("Expected ok diff in empty SHA-256 repo.");
			}
			expect(emptyRepoDiff.diff.files.map((f) => f.path)).toEqual(["hello.ts"]);
			expect(emptyRepoDiff.diff.files[0]?.status).toBe("added");
		});

		await repo.git(["add", "hello.ts"]);
		await repo.git(["commit", "-m", "initial sha256 commit"]);
		await repo.writeFile("hello.ts", "export const v = 2;\n");

		await assertRepoUntouched(repo, async () => {
			const workspace = await resolveWorkspace(repo.dir);
			const vcs = await createGitVcs(workspace, dataDir);
			const headBase = await vcs.currentBase();
			expect(headBase).toHaveLength(64);

			const committedDiff = await vcs.sync(headBase);
			expect(committedDiff.diff.kind).toBe("ok");
			if (committedDiff.diff.kind !== "ok") {
				throw new Error("Expected ok diff in committed SHA-256 repo.");
			}
			expect(committedDiff.diff.files).toHaveLength(1);
			expect(committedDiff.diff.files[0]?.status).toBe("modified");
		});
	});

	it("treats a linked worktree as its own Workspace with its own data dir and index", async () => {
		// Setup: a main repo and a linked worktree on a separate branch, with different staged edits
		//   in each worktree's index.
		// Expect: resolveWorkspace returns distinct paths and data dirs; syncing the linked worktree
		//   uses its own index and leaves both the worktree and main repo git metadata untouched.
		const mainRepo = trackRepo(
			await makeRepo({
				commits: [
					{
						message: "initial",
						files: { "shared.ts": "export const x = 1;\n" },
					},
				],
			}),
		);
		const worktreeParent = await makeTempDir("lcr-worktree-parent-");
		const worktreeDir = path.join(worktreeParent, "linked-wt");
		await mainRepo.git(["worktree", "add", "-b", "wt-branch", worktreeDir]);

		// Stage a change only in the main repo and a different change only in the linked worktree.
		await mainRepo.writeFile("main-only.ts", "export const mainOnly = true;\n");
		await mainRepo.git(["add", "main-only.ts"]);

		await mainRepo.git(["-C", worktreeDir, "config", "user.name", "LCR Test"]);
		const wtFile = path.join(worktreeDir, "wt-only.ts");
		await mainRepo.writeFile(
			path.relative(mainRepo.dir, wtFile),
			"export const wtOnly = true;\n",
		);
		await mainRepo.git(["add", "wt-only.ts"], { cwd: worktreeDir });

		const xdgRoot = await makeTempDir("lcr-xdg-wt-");
		const env = { ...process.env, XDG_DATA_HOME: xdgRoot };

		await assertRepoUntouched(worktreeDir, async () => {
			const mainWs = await resolveWorkspace(mainRepo.dir, env);
			const wtWs = await resolveWorkspace(worktreeDir, env);

			expect(wtWs.path).not.toBe(mainWs.path);
			expect(wtWs.gitDir).not.toBe(mainWs.gitDir);
			expect(wtWs.commonDir).toBe(mainWs.commonDir);
			expect(wtWs.indexPath).not.toBe(mainWs.indexPath);

			const mainDataDir = workspaceDataDir(mainWs, env);
			const wtDataDir = workspaceDataDir(wtWs, env);
			expect(wtDataDir).not.toBe(mainDataDir);

			const wtVcs = await createGitVcs(wtWs, wtDataDir, env);
			const wtBase = await wtVcs.currentBase();
			const wtDiff = await wtVcs.sync(wtBase);

			expect(wtDiff.diff.kind).toBe("ok");
			if (wtDiff.diff.kind !== "ok") {
				throw new Error("Expected ok diff in linked worktree.");
			}
			expect(wtDiff.diff.files.map((f) => f.path)).toEqual(["wt-only.ts"]);
		});
	});

	it("reports conflicted paths and shows conflict markers as content during a mid-merge conflict (D5)", async () => {
		// Setup: two diverging branches modifying the same line of `conflict.txt`; merge fails with conflict.
		// Expect: sync succeeds, `conflicts` lists `["conflict.txt"]`, and the diff hunk contains
		//   the git conflict markers (`<<<<<<<`, `=======`, `>>>>>>>`) as file content.
		const repo = trackRepo(
			await makeRepo({
				commits: [
					{
						message: "base",
						files: { "conflict.txt": "line 1\noriginal\nline 3\n" },
					},
				],
			}),
		);

		await repo.git(["checkout", "-b", "feature"]);
		await repo.writeFile("conflict.txt", "line 1\nfrom feature\nline 3\n");
		await repo.git(["add", "conflict.txt"]);
		await repo.git(["commit", "-m", "feature edit"]);

		await repo.git(["checkout", "main"]);
		await repo.writeFile("conflict.txt", "line 1\nfrom main\nline 3\n");
		await repo.git(["add", "conflict.txt"]);
		await repo.git(["commit", "-m", "main edit"]);

		// Trigger a merge conflict (git merge exits non-zero).
		await expect(repo.git(["merge", "feature"])).rejects.toThrow();

		const dataDir = await makeTempDir("lcr-conflict-data-");

		await assertRepoUntouched(repo, async () => {
			const workspace = await resolveWorkspace(repo.dir);
			const vcs = await createGitVcs(workspace, dataDir);
			const base = await vcs.currentBase();
			const diff = await vcs.sync(base);

			expect(diff.conflicts).toEqual(["conflict.txt"]);
			expect(diff.diff.kind).toBe("ok");
			if (diff.diff.kind !== "ok") {
				throw new Error("Expected ok diff during merge conflict.");
			}

			const conflictFile = diff.diff.files.find(
				(f) => f.path === "conflict.txt",
			);
			expect(conflictFile).toBeDefined();
			const addedLines =
				conflictFile?.hunks
					.flatMap((h) => h.lines)
					.filter((l) => l.kind === "add")
					.map((l) => l.text) ?? [];
			expect(addedLines.some((line) => line.startsWith("<<<<<<<"))).toBe(true);
			expect(addedLines).toContain("=======");
			expect(addedLines.some((line) => line.startsWith(">>>>>>>"))).toBe(true);
		});
	});

	it("handles a pruned Base cleanly: GET ui/diff returns base-missing, Base Threads become Outdated, work Threads relocate, and Submit succeeds (DS5)", async () => {
		// Setup: commit 1 -> commit 2; start a Review pinned to commit 2 with one Base-side Thread
		//   and one working-tree Thread, then Submit both. Reset back to commit 1, expire reflogs,
		//   and `git gc --prune=now` so commit 2 is gone from git, while inserting 2 lines above the
		//   working-tree anchor.
		// Expect: GET ui/diff returns `diff.kind === "base-missing"`, Base-side Thread is Outdated
		//   with its snapshot in `pending`, working-tree Thread relocates to line 4, and drafting a
		//   new Comment + Submit still succeeds.
		const repo = trackRepo(
			await makeRepo({
				commits: [
					{
						message: "commit 1",
						files: {
							"base.txt": "line 1\nline 2\nline 3\n",
							"work.txt": "alpha\nbeta\ngamma\n",
						},
					},
					{
						message: "commit 2 (will be pruned)",
						files: {
							"base.txt": "line 1\nbase-only\nline 3\n",
							"work.txt": "alpha\nbeta\ngamma\n",
						},
					},
				],
			}),
		);

		const dataDir = await makeTempDir("lcr-pruned-base-data-");
		const uiDir = await makeTempDir("lcr-pruned-base-ui-");
		const workspace = await resolveWorkspace(repo.dir);
		const vcs = await createGitVcs(workspace, dataDir);
		const store = await openStore(dataDir);
		stores.push(store);
		const bus = createEventBus();
		const service = createReviewService({ store, vcs, bus });
		const app = createApp({
			token: TEST_TOKEN,
			port: TEST_PORT,
			services: {
				health: () => ({
					workspace: workspace.path,
					version: "0.0.1",
					pid: process.pid,
				}),
				shutdown: async () => undefined,
				review: service,
				bus,
			},
			ui: { kind: "dir", dir: uiDir },
			log: () => undefined,
		});

		// Create edits so both base.txt (deleted line) and work.txt (modified line) appear in diff.
		await repo.writeFile("base.txt", "line 1\nline 3\n");
		await repo.writeFile("work.txt", "alpha\nbeta-edited\ngamma\n");

		const initialDiff = await service.reviewer.getDiff();
		const pinnedBase = initialDiff.base;

		const baseThread = await service.reviewer.createThread({
			kind: "line",
			base: pinnedBase,
			path: "base.txt",
			side: "base",
			start: 2,
			end: 2,
			snapshot: ["base-only"],
			contextBefore: ["line 1"],
			contextAfter: ["line 3"],
			body: "Why was base-only removed?",
		});
		const workThread = await service.reviewer.createThread({
			kind: "line",
			base: pinnedBase,
			path: "work.txt",
			side: "work",
			start: 2,
			end: 2,
			snapshot: ["beta-edited"],
			contextBefore: ["alpha"],
			contextAfter: ["gamma"],
			body: "Check beta-edited",
		});
		service.reviewer.submit();

		// Prune the pinned Base commit from the repository.
		await repo.git(["reset", "--hard", "HEAD~1"]);
		await repo.git([
			"reflog",
			"expire",
			"--expire=now",
			"--expire-unreachable=now",
			"--all",
		]);
		await repo.git(["gc", "--prune=now"]);
		expect(await vcs.baseExists(pinnedBase)).toBe(false);

		// Insert 2 lines above `beta-edited` in work.txt so the working-tree Thread must relocate to line 4.
		await repo.writeFile(
			"work.txt",
			"inserted 1\ninserted 2\nalpha\nbeta-edited\ngamma\n",
		);

		await assertRepoUntouched(repo, async () => {
			const diffRes = await uiRequest(app, "/api/v1/ui/diff");
			expect(diffRes.status).toBe(200);
			const diffBody = (await diffRes.json()) as DiffResponse;
			expect(diffBody.diff).toEqual({ kind: "base-missing" });
			expect(diffBody.positions[String(baseThread.id)]).toEqual({
				path: "base.txt",
				start: 2,
				end: 2,
				outdated: true,
			});
			expect(diffBody.positions[String(workThread.id)]).toEqual({
				path: "work.txt",
				start: 4,
				end: 4,
				outdated: false,
			});

			const pending = await service.author.pending();
			expect(pending.kind).toBe("items");
			if (pending.kind !== "items") {
				throw new Error("Expected pending items.");
			}
			const pendingBase = pending.threads.find((t) => t.id === baseThread.id);
			const pendingWork = pending.threads.find((t) => t.id === workThread.id);
			expect(pendingBase).toMatchObject({
				id: baseThread.id,
				outdated: true,
				code: { snapshot: ["base-only"] },
			});
			expect(pendingWork).toMatchObject({
				id: workThread.id,
				outdated: false,
				anchor: { path: "work.txt", side: "work", start: 4, end: 4 },
				code: { lines: ["beta-edited"] },
			});

			// Drafting a follow-up Comment and Submitting still work while Base is missing.
			const commentRes = await uiRequest(
				app,
				`/api/v1/ui/threads/${workThread.id}/comments`,
				{
					method: "POST",
					body: { body: "Follow-up while base is missing" },
				},
			);
			expect(commentRes.status).toBe(201);

			const submitRes = await uiRequest(app, "/api/v1/ui/submit", {
				method: "POST",
			});
			expect(submitRes.status).toBe(200);
			const submitBody = (await submitRes.json()) as { submitted: number };
			expect(submitBody.submitted).toBe(1);
		});

		bus.close();
	});

	it("lists a submodule pointer change as status 'submodule' with Subproject summary without descending into it", async () => {
		// Setup: parent repo with a committed submodule at commit A, then advance the submodule
		//   to commit B (which adds a file inside the submodule).
		// Expect: sync lists `deps/sub` with status `"submodule"`, `Subproject <old>→<new>` summary,
		//   and does not include any files from inside `deps/sub/`.
		const subRepo = trackRepo(
			await makeRepo({
				commits: [{ message: "sub commit 1", files: { "sub.txt": "v1\n" } }],
			}),
		);
		const parentRepo = trackRepo(
			await makeRepo({
				commits: [{ message: "parent init", files: { "README.md": "hi\n" } }],
			}),
		);

		await parentRepo.git([
			"-c",
			"protocol.file.allow=always",
			"submodule",
			"add",
			subRepo.dir,
			"deps/sub",
		]);
		await parentRepo.git(["commit", "-m", "add submodule"]);

		const subDir = path.join(parentRepo.dir, "deps/sub");
		const oldSubSha = (
			await parentRepo.git(["rev-parse", "HEAD"], { cwd: subDir })
		).trim();

		// Advance the submodule's HEAD to a new commit containing a new inner file.
		await parentRepo.writeFile(
			"deps/sub/inner.ts",
			"export const inner = 1;\n",
		);
		await parentRepo.git(["add", "inner.ts"], { cwd: subDir });
		await parentRepo.git(["commit", "-m", "sub commit 2"], { cwd: subDir });
		const newSubSha = (
			await parentRepo.git(["rev-parse", "HEAD"], { cwd: subDir })
		).trim();

		const dataDir = await makeTempDir("lcr-submodule-data-");

		await assertRepoUntouched(parentRepo, async () => {
			const workspace = await resolveWorkspace(parentRepo.dir);
			const vcs = await createGitVcs(workspace, dataDir);
			const base = await vcs.currentBase();
			const diff = await vcs.sync(base);

			expect(diff.diff.kind).toBe("ok");
			if (diff.diff.kind !== "ok") {
				throw new Error("Expected ok diff for submodule change.");
			}
			expect(diff.diff.files).toHaveLength(1);
			const entry = diff.diff.files[0];
			expect(entry?.path).toBe("deps/sub");
			expect(entry?.status).toBe("submodule");
			expect(entry?.submodule).toEqual({
				oldSha: oldSubSha,
				newSha: newSubSha,
				summary: `Subproject ${oldSubSha.slice(0, 7)}→${newSubSha.slice(0, 7)}`,
			});
			// Verify lcr did not descend into the submodule tree.
			expect(diff.diff.files.some((f) => f.path.startsWith("deps/sub/"))).toBe(
				false,
			);
		});
	});

	it("shows a changed symlink as status 'symlink' with a diff of its target text", async () => {
		// Setup: commit a symlink `current -> target-a.txt`, then retarget it to `target-b.txt`.
		// Expect: sync lists `current` with status `"symlink"` and hunk lines `-target-a.txt` / `+target-b.txt`.
		const repo = trackRepo(
			await makeRepo({
				commits: [
					{
						message: "init targets",
						files: { "target-a.txt": "A\n", "target-b.txt": "B\n" },
					},
				],
			}),
		);
		const linkPath = path.join(repo.dir, "current");
		await symlink("target-a.txt", linkPath);
		await repo.git(["add", "current"]);
		await repo.git(["commit", "-m", "add symlink"]);

		await unlink(linkPath);
		await symlink("target-b.txt", linkPath);

		const dataDir = await makeTempDir("lcr-symlink-data-");

		await assertRepoUntouched(repo, async () => {
			const workspace = await resolveWorkspace(repo.dir);
			const vcs = await createGitVcs(workspace, dataDir);
			const base = await vcs.currentBase();
			const diff = await vcs.sync(base);

			expect(diff.diff.kind).toBe("ok");
			if (diff.diff.kind !== "ok") {
				throw new Error("Expected ok diff for symlink change.");
			}
			expect(diff.diff.files).toHaveLength(1);
			const entry = diff.diff.files[0];
			expect(entry?.path).toBe("current");
			expect(entry?.status).toBe("symlink");
			const lines = entry?.hunks.flatMap((h) => h.lines) ?? [];
			expect(lines).toEqual([
				{ kind: "del", oldNo: 1, text: "target-a.txt", noNewline: true },
				{ kind: "add", newNo: 1, text: "target-b.txt", noNewline: true },
			]);
		});
	});

	it("succeeds with no special handling in detached HEAD and mid-rebase states (D5)", async () => {
		// Setup: create a repo, check out a detached HEAD and edit a file; then trigger a mid-rebase
		//   conflict on a feature branch rebased onto main.
		// Expect: sync succeeds in both detached HEAD and mid-rebase states without touching .git.
		const repo = trackRepo(
			await makeRepo({
				commits: [
					{ message: "c1", files: { "app.ts": "export const v = 1;\n" } },
					{ message: "c2", files: { "app.ts": "export const v = 2;\n" } },
				],
			}),
		);
		const dataDir = await makeTempDir("lcr-detached-rebase-data-");

		// 1. Detached HEAD state.
		await repo.git(["checkout", "--detach", "HEAD~1"]);
		await repo.writeFile("app.ts", "export const v = 99;\n");

		await assertRepoUntouched(repo, async () => {
			const workspace = await resolveWorkspace(repo.dir);
			const vcs = await createGitVcs(workspace, dataDir);
			const base = await vcs.currentBase();
			const diff = await vcs.sync(base);

			expect(diff.conflicts).toEqual([]);
			expect(diff.diff.kind).toBe("ok");
			if (diff.diff.kind !== "ok") {
				throw new Error("Expected ok diff in detached HEAD.");
			}
			expect(diff.diff.files.map((f) => f.path)).toEqual(["app.ts"]);
		});

		// 2. Mid-rebase state (paused on conflict).
		await repo.git(["checkout", "--", "app.ts"]);
		await repo.git(["checkout", "-b", "rebase-branch"]);
		await repo.writeFile("app.ts", "export const v = 3;\n");
		await repo.git(["add", "app.ts"]);
		await repo.git(["commit", "-m", "branch edit"]);

		// Rebasing `rebase-branch` onto `main` conflicts on `app.ts` and pauses mid-rebase.
		await expect(repo.git(["rebase", "main"])).rejects.toThrow();

		await assertRepoUntouched(repo, async () => {
			const workspace = await resolveWorkspace(repo.dir);
			const vcs = await createGitVcs(workspace, dataDir);
			const base = await vcs.currentBase();
			const diff = await vcs.sync(base);

			expect(diff.conflicts).toEqual(["app.ts"]);
			expect(diff.diff.kind).toBe("ok");
			if (diff.diff.kind !== "ok") {
				throw new Error("Expected ok diff during mid-rebase.");
			}
			expect(diff.diff.files.map((f) => f.path)).toEqual(["app.ts"]);
		});
	});
});
