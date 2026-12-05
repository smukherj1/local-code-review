import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/server/http/index.js";
import {
	createGitVcs,
	resolveWorkspace,
} from "../../src/server/io/vcs/index.js";
import {
	createEventBus,
	createReviewService,
} from "../../src/server/services/index.js";
import { openStore, type Store } from "../../src/server/storage/index.js";
import {
	type DiffResponse,
	type FileContent,
	type ThreadDto,
	TreeResponseSchema,
} from "../../src/shared/index.js";
import {
	assertRepoUntouched,
	makeRepo,
	type RepoHandle,
} from "../helpers/git-repo.js";

const TEST_PORT = 43225;
const TEST_TOKEN = "m15-full-file-token";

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

describe("M15 full-file view, tree, and file-access safety [integration]", () => {
	it("serves GET ui/tree and enforces strict blob-only file safety on GET ui/file", async () => {
		// Setup: a git repo with a tracked file, an untracked non-ignored file, an ignored `.env`,
		//   a symlink pointing to a secret file outside the Workspace, and a symlink pointing to
		//   an outside directory containing that secret file.
		// Expect:
		//   - GET ui/tree lists tracked + untracked non-ignored files and excludes `.env`.
		//   - GET ui/file returns 404 for `../etc/passwd`, an absolute path, ignored `.env`, and
		//     traversing through a directory symlink.
		//   - GET ui/file on the file symlink returns its target path text, never the target's content.
		//   - Repo metadata stays byte-for-byte untouched (C1).
		const outsideDir = await makeTempDir("lcr-outside-secret-");
		const outsideSecretPath = path.join(outsideDir, "secret.txt");
		await writeFile(outsideSecretPath, "TOP_SECRET_OUTSIDE_CONTENT\n", "utf8");

		const repo = trackRepo(
			await makeRepo({
				commits: [
					{
						message: "init",
						files: {
							".gitignore": ".env\n",
							"src/app.ts": "export const app = 1;\n",
						},
					},
				],
			}),
		);
		const dataDir = await makeTempDir("lcr-m15-safety-data-");

		await repo.writeFile(".env", "SECRET_KEY=do-not-expose\n");
		await repo.writeFile("src/untracked.ts", "export const u = 2;\n");
		await symlink(outsideSecretPath, path.join(repo.dir, "escape-link.txt"));
		await symlink(outsideDir, path.join(repo.dir, "escape-dir"));

		await assertRepoUntouched(repo, async () => {
			const workspace = await resolveWorkspace(repo.dir);
			const store = await openStore(dataDir);
			stores.push(store);
			const vcs = await createGitVcs(workspace, dataDir);
			const bus = createEventBus();
			const review = createReviewService({ store, vcs, bus });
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
					review,
					bus,
				},
				ui: { kind: "dir", dir: path.join(dataDir, "no-ui") },
				log: () => undefined,
			});

			const diffRes = await uiRequest(app, "/api/v1/ui/diff");
			expect(diffRes.status).toBe(200);
			const diffBody = (await diffRes.json()) as DiffResponse;

			// 1. GET ui/tree lists tracked + untracked non-ignored files, never ignored `.env`.
			const treeRes = await uiRequest(
				app,
				`/api/v1/ui/tree?snapshot=${encodeURIComponent(diffBody.snapshot)}`,
			);
			expect(treeRes.status).toBe(200);
			const tree = TreeResponseSchema.parse(await treeRes.json());
			expect(tree.snapshot).toBe(diffBody.snapshot);
			expect(tree.files).toContain("src/app.ts");
			expect(tree.files).toContain("src/untracked.ts");
			expect(tree.files).not.toContain(".env");

			// Unknown snapshot returns 404.
			const badTreeRes = await uiRequest(
				app,
				"/api/v1/ui/tree?snapshot=deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
			);
			expect(badTreeRes.status).toBe(404);

			// 2. Path traversal `../etc/passwd` returns 404.
			const traversalRes = await uiRequest(
				app,
				`/api/v1/ui/file?snapshot=${encodeURIComponent(diffBody.snapshot)}&path=${encodeURIComponent("../etc/passwd")}&side=work`,
			);
			expect(traversalRes.status).toBe(404);

			// 3. Absolute path returns 404.
			const absRes = await uiRequest(
				app,
				`/api/v1/ui/file?snapshot=${encodeURIComponent(diffBody.snapshot)}&path=${encodeURIComponent(outsideSecretPath)}&side=work`,
			);
			expect(absRes.status).toBe(404);

			// 4. Ignored `.env` is not in the snapshot tree and returns 404.
			const ignoredRes = await uiRequest(
				app,
				`/api/v1/ui/file?snapshot=${encodeURIComponent(diffBody.snapshot)}&path=.env&side=work`,
			);
			expect(ignoredRes.status).toBe(404);

			// 5. Traversing through a symlinked directory pointing outside returns 404.
			const symlinkDirTraverseRes = await uiRequest(
				app,
				`/api/v1/ui/file?snapshot=${encodeURIComponent(diffBody.snapshot)}&path=${encodeURIComponent("escape-dir/secret.txt")}&side=work`,
			);
			expect(symlinkDirTraverseRes.status).toBe(404);

			// 6. Requesting the symlink itself returns its target path text, never the target's content.
			const symlinkRes = await uiRequest(
				app,
				`/api/v1/ui/file?snapshot=${encodeURIComponent(diffBody.snapshot)}&path=escape-link.txt&side=work`,
			);
			expect(symlinkRes.status).toBe(200);
			const symlinkBody = (await symlinkRes.json()) as FileContent;
			expect(symlinkBody).toEqual({ kind: "text", text: outsideSecretPath });
			if (symlinkBody.kind === "text") {
				expect(symlinkBody.text).not.toContain("TOP_SECRET_OUTSIDE_CONTENT");
			}
		});
	});

	it("relocates a Thread anchored on an unchanged file when lines are inserted above it (T2, T4)", async () => {
		// Setup: a repo with an unchanged file `unchanged.ts` (10 lines) and no initial diff.
		//   The Reviewer creates a Line Thread on line 6 of `unchanged.ts` and Submits.
		//   Then 4 new lines are inserted at the top of `unchanged.ts`.
		// Expect: on the next sync (`GET ui/diff` and `author.pending()`), the Thread relocates
		//   from line 6 to line 10 without becoming Outdated, with matching anchored code.
		const originalLines = Array.from(
			{ length: 10 },
			(_, idx) => `const line${idx + 1} = ${idx + 1};`,
		);
		const repo = trackRepo(
			await makeRepo({
				commits: [
					{
						message: "init",
						files: {
							"unchanged.ts": `${originalLines.join("\n")}\n`,
						},
					},
				],
			}),
		);
		const dataDir = await makeTempDir("lcr-m15-unchanged-reloc-");

		await assertRepoUntouched(repo, async () => {
			const workspace = await resolveWorkspace(repo.dir);
			const store = await openStore(dataDir);
			stores.push(store);
			const vcs = await createGitVcs(workspace, dataDir);
			const bus = createEventBus();
			const service = createReviewService({ store, vcs, bus });

			const initialDiff = await service.reviewer.getDiff();
			expect(initialDiff.diff.kind).toBe("ok");
			if (initialDiff.diff.kind === "ok") {
				expect(initialDiff.diff.files).toEqual([]);
			}

			// Create a Line Thread on line 6 of the unchanged file.
			const created: ThreadDto = await service.reviewer.createThread({
				kind: "line",
				base: initialDiff.base,
				path: "unchanged.ts",
				basePath: "unchanged.ts",
				side: "work",
				start: 6,
				end: 6,
				snapshot: [originalLines[5] as string],
				contextBefore: originalLines.slice(2, 5),
				contextAfter: originalLines.slice(6, 9),
				body: "Check line 6",
			});
			expect(created.kind).toBe("line");
			if (created.kind === "line") {
				expect(created.curStart).toBe(6);
				expect(created.curEnd).toBe(6);
				expect(created.outdated).toBe(false);
			}

			service.reviewer.submit();

			// Insert 4 lines above line 6 on disk.
			const updatedLines = [
				"// header 1",
				"// header 2",
				"// header 3",
				"// header 4",
				...originalLines,
			];
			await repo.writeFile("unchanged.ts", `${updatedLines.join("\n")}\n`);

			// Agent pending syncs and sees the Thread relocated to line 10.
			const pending = await service.author.pending();
			expect(pending.kind).toBe("items");
			if (pending.kind === "items") {
				expect(pending.threads).toHaveLength(1);
				const thread = pending.threads[0];
				expect(thread?.outdated).toBe(false);
				expect(thread?.anchor).toEqual({
					path: "unchanged.ts",
					side: "work",
					start: 10,
					end: 10,
				});
			}

			// Reviewer Reload (`getDiff`) also reports the relocated position at line 10.
			const reloaded = await service.reviewer.getDiff();
			expect(reloaded.positions[String(created.id)]).toEqual({
				path: "unchanged.ts",
				start: 10,
				end: 10,
				outdated: false,
			});
		});
	});
});
