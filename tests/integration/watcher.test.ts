import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/server/http/index.js";
import {
	createGitVcs,
	resolveWorkspace,
} from "../../src/server/io/vcs/index.js";
import {
	startWatcher,
	type WatcherHandle,
} from "../../src/server/io/watch/index.js";
import {
	createEventBus,
	createReviewService,
} from "../../src/server/services/index.js";
import { openStore, type Store } from "../../src/server/storage/index.js";
import {
	assertRepoUntouched,
	makeRepo,
	type RepoHandle,
} from "../helpers/git-repo.js";

const repos: RepoHandle[] = [];
const tempDirs: string[] = [];
const watchers: WatcherHandle[] = [];
const stores: Store[] = [];

async function makeTempDir(prefix: string): Promise<string> {
	const dir = await mkdtemp(path.join(tmpdir(), prefix));
	tempDirs.push(dir);
	return realpath(dir);
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

afterEach(async () => {
	while (watchers.length > 0) {
		await watchers.pop()?.close();
	}
	while (stores.length > 0) {
		stores.pop()?.close();
	}
	while (repos.length > 0) {
		await repos.pop()?.cleanup();
	}
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir !== undefined) {
			await rm(dir, { recursive: true, force: true });
		}
	}
});

describe("watcher [integration]", () => {
	it("notifies on tracked edits and .git/HEAD changes while skipping ignored node_modules", async () => {
		// Setup: real git repo with .gitignore ignoring node_modules/, an existing node_modules/pkg/index.js,
		//   and a tracked src/app.ts. Start real chokidar watcher backed by vcs.ignoredDirs().
		// Action & Expect:
		//   1. Creating a file inside ignored node_modules/ does not invoke onChange.
		//   2. Editing tracked src/app.ts invokes onChange within 1 s.
		//   3. Switching branches (updating .git/HEAD) invokes onChange within 1 s.
		const repo = await makeRepo({
			commits: [
				{
					message: "initial",
					files: {
						".gitignore": "node_modules/\n",
						"src/app.ts": "export const version = 1;\n",
					},
				},
			],
		});
		repos.push(repo);
		await repo.writeFile("node_modules/pkg/index.js", "module.exports = 1;\n");

		const dataDir = await makeTempDir("lcr-watch-data-");
		const workspace = await resolveWorkspace(repo.dir);
		const vcs = await createGitVcs(workspace, dataDir);

		expect(await vcs.ignoredDirs()).toContain("node_modules");

		let changeCount = 0;
		const watcher = await startWatcher({
			root: workspace.path,
			gitDirs: [workspace.gitDir, workspace.commonDir],
			getIgnoredDirs: () => vcs.ignoredDirs(),
			onChange: () => {
				changeCount += 1;
			},
			intervalMs: 50,
		});
		watchers.push(watcher);

		// 1. Writing inside ignored node_modules/ must not trigger onChange.
		await repo.writeFile("node_modules/pkg/other.js", "module.exports = 2;\n");
		await delay(300);
		expect(changeCount).toBe(0);

		// 2. Editing a tracked file triggers onChange within 1 s.
		await repo.writeFile("src/app.ts", "export const version = 2;\n");
		await expect.poll(() => changeCount, { timeout: 1_000 }).toBeGreaterThan(0);

		// Let throttle window settle before checking .git/HEAD.
		await delay(100);
		const countBeforeHeadChange = changeCount;

		// 3. Changing .git/HEAD triggers onChange within 1 s.
		await repo.git(["checkout", "-b", "feature-branch"]);
		await expect
			.poll(() => changeCount, { timeout: 1_000 })
			.toBeGreaterThan(countBeforeHeadChange);
	});

	it("throttles a burst of 50 writes to at most once per 250 ms", async () => {
		// Setup: real git repo with a tracked file and watcher using the default 250 ms interval.
		// Action: perform a rapid burst of 50 sequential writes to the tracked file.
		// Expect: onChange is called at least once, consecutive calls are spaced by >= 200 ms
		//   (accounting for timer jitter around 250 ms), and total calls stay bounded by burst duration / 250 ms.
		const repo = await makeRepo({
			commits: [
				{
					message: "initial",
					files: { "burst.txt": "0\n" },
				},
			],
		});
		repos.push(repo);

		const dataDir = await makeTempDir("lcr-watch-burst-");
		const workspace = await resolveWorkspace(repo.dir);
		const vcs = await createGitVcs(workspace, dataDir);

		const timestamps: number[] = [];
		const watcher = await startWatcher({
			root: workspace.path,
			gitDirs: [workspace.gitDir, workspace.commonDir],
			getIgnoredDirs: () => vcs.ignoredDirs(),
			onChange: () => {
				timestamps.push(Date.now());
			},
			intervalMs: 250,
		});
		watchers.push(watcher);

		const burstStart = Date.now();
		for (let i = 1; i <= 50; i += 1) {
			await repo.writeFile("burst.txt", `write ${i}\n`);
		}
		// Wait long enough for any trailing throttled emission to flush.
		await delay(400);
		const totalWindowMs = Date.now() - burstStart;

		expect(timestamps.length).toBeGreaterThanOrEqual(1);
		// Upper bound: at most 1 leading call + floor(totalWindowMs / 250) + 1 trailing margin.
		const maxAllowedCalls = Math.floor(totalWindowMs / 250) + 2;
		expect(timestamps.length).toBeLessThanOrEqual(maxAllowedCalls);
		expect(timestamps.length).toBeLessThan(10);

		for (let i = 1; i < timestamps.length; i += 1) {
			const prev = timestamps[i - 1] ?? 0;
			const curr = timestamps[i] ?? 0;
			expect(curr - prev).toBeGreaterThanOrEqual(200);
		}
	});

	it("does not trigger the watcher when GET /api/v1/ui/diff runs a sync", async () => {
		// Setup: real git repo with a modified file, Store, GitVcs, ReviewService, Hono app,
		//   and an active watcher on the Workspace and git dirs.
		// Action: call GET /api/v1/ui/diff twice while wrapped in assertRepoUntouched.
		// Expect: both requests return 200 with the file diff, the repo's .git state is untouched,
		//   and the watcher fires 0 times because sync only writes to lcr's private dataDir.
		const repo = await makeRepo({
			commits: [
				{
					message: "initial",
					files: { "src/index.ts": "export const a = 1;\n" },
				},
			],
		});
		repos.push(repo);
		await repo.writeFile("src/index.ts", "export const a = 2;\n");

		const dataDir = await makeTempDir("lcr-watch-sync-");
		const workspace = await resolveWorkspace(repo.dir);
		const vcs = await createGitVcs(workspace, dataDir);
		const store = await openStore(dataDir);
		stores.push(store);
		const bus = createEventBus();
		const review = createReviewService({ store, vcs, bus });

		const port = 43210;
		const token = "test-watcher-sync-token";
		const app = createApp({
			token,
			port,
			ui: { kind: "dir", dir: dataDir },
			log: () => undefined,
			services: {
				health: () => ({
					workspace: workspace.path,
					version: "0.0.1",
					pid: process.pid,
				}),
				shutdown: async () => undefined,
				review,
				bus,
			},
		});

		let changeCount = 0;
		const watcher = await startWatcher({
			root: workspace.path,
			gitDirs: [workspace.gitDir, workspace.commonDir],
			getIgnoredDirs: () => vcs.ignoredDirs(),
			onChange: () => {
				changeCount += 1;
			},
			intervalMs: 50,
		});
		watchers.push(watcher);

		await assertRepoUntouched(repo, async () => {
			for (let i = 0; i < 2; i += 1) {
				const res = await app.request("/api/v1/ui/diff", {
					headers: {
						host: `127.0.0.1:${port}`,
						cookie: `lcr_${port}=${token}`,
					},
				});
				expect(res.status).toBe(200);
				const body = (await res.json()) as {
					diff: { kind: "ok"; files: unknown[] } | { kind: "base-missing" };
				};
				expect(body.diff.kind).toBe("ok");
				if (body.diff.kind !== "ok") {
					throw new Error("Expected ok diff.");
				}
				expect(body.diff.files).toHaveLength(1);
			}
			await delay(300);
		});

		expect(changeCount).toBe(0);
		bus.close();
	});
});
