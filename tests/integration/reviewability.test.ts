import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
	type DiffFileResponse,
	type DiffResponse,
	type FileContent,
	MAX_FILE_BYTES,
	MAX_FILE_LINES,
	MAX_UNTRACKED,
	type ThreadDto,
} from "../../src/shared/index.js";
import {
	assertRepoUntouched,
	makeRepo,
	type RepoHandle,
} from "../helpers/git-repo.js";

const TEST_PORT = 43220;
const TEST_TOKEN = "reviewability-test-token";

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

describe("M14 reviewability limits [integration]", () => {
	it("classifies git numstat binary files and invalid UTF-8 files as binary with no hunks", async () => {
		// Setup: a repo with one NUL-containing binary file and one invalid UTF-8 file (without NUL bytes).
		// Expect: both are classified as `reviewable: { kind: "binary" }` with empty hunks, while
		//   a normal UTF-8 file stays `reviewable: { kind: "ok" }` with hunks.
		const repo = trackRepo(
			await makeRepo({
				commits: [{ message: "init", files: { "readme.txt": "hello\n" } }],
			}),
		);
		const dataDir = await makeTempDir("lcr-binary-data-");

		await writeFile(
			path.join(repo.dir, "image.bin"),
			Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]),
		);
		await writeFile(
			path.join(repo.dir, "invalid-utf8.txt"),
			Buffer.from([0xff, 0xfe, 0x61, 0x62, 0x63, 0x0a]),
		);
		await repo.writeFile("readme.txt", "hello\nworld\n");

		await assertRepoUntouched(repo, async () => {
			const workspace = await resolveWorkspace(repo.dir);
			const vcs = await createGitVcs(workspace, dataDir);
			const base = await vcs.currentBase();
			const snap = await vcs.sync(base);

			expect(snap.untrackedOverflow).toBe(false);
			expect(snap.diff.kind).toBe("ok");
			if (snap.diff.kind !== "ok") {
				return;
			}

			const byPath = new Map(snap.diff.files.map((f) => [f.path, f]));
			expect(byPath.get("image.bin")?.reviewable).toEqual({ kind: "binary" });
			expect(byPath.get("image.bin")?.hunks).toEqual([]);
			expect(byPath.get("invalid-utf8.txt")?.reviewable).toEqual({
				kind: "binary",
			});
			expect(byPath.get("invalid-utf8.txt")?.hunks).toEqual([]);
			expect(byPath.get("readme.txt")?.reviewable).toEqual({ kind: "ok" });
			expect(byPath.get("readme.txt")?.hunks.length).toBeGreaterThan(0);
		});
	});

	it("collapses a 2 MB text file as large, loads its hunks via GET ui/diff/file, supports force=1 on ui/file, and allows creating a Thread", async () => {
		// Setup: a repo with a 2 MB text file (> MAX_FILE_BYTES) and a >20k-line text file (> MAX_FILE_LINES).
		// Expect: GET ui/diff classifies both as collapsed/large with empty hunks; GET ui/diff/file
		//   returns the 2 MB file's hunks from the snapshot; GET ui/file returns too-large without
		//   force=1 and text with force=1; creating a Line Thread on the 2 MB file succeeds.
		const repo = trackRepo(
			await makeRepo({
				commits: [{ message: "init", files: { "seed.txt": "seed\n" } }],
			}),
		);
		const dataDir = await makeTempDir("lcr-large-data-");

		const linePayload = `${"x".repeat(100)}\n`;
		const lineCountFor2Mb = Math.ceil(
			(2 * MAX_FILE_BYTES) / linePayload.length,
		);
		const bigText = Array.from(
			{ length: lineCountFor2Mb },
			(_, idx) => `L${idx + 1} ${"x".repeat(95)}`,
		).join("\n");
		await repo.writeFile("big.txt", `${bigText}\n`);

		const manyLinesText = `${Array.from(
			{ length: MAX_FILE_LINES + 1 },
			(_, idx) => `n${idx + 1}`,
		).join("\n")}\n`;
		await repo.writeFile("many-lines.txt", manyLinesText);

		await assertRepoUntouched(repo, async () => {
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
				ui: { kind: "dir", dir: dataDir },
				log: () => undefined,
			});

			const diffRes = await uiRequest(app, "/api/v1/ui/diff");
			expect(diffRes.status).toBe(200);
			const diffBody = (await diffRes.json()) as DiffResponse;
			expect(diffBody.untrackedOverflow).toBe(false);
			expect(diffBody.diff.kind).toBe("ok");
			if (diffBody.diff.kind !== "ok") {
				return;
			}

			const bigEntry = diffBody.diff.files.find((f) => f.path === "big.txt");
			expect(bigEntry?.reviewable).toEqual({
				kind: "collapsed",
				reason: "large",
			});
			expect(bigEntry?.hunks).toEqual([]);

			const manyLinesEntry = diffBody.diff.files.find(
				(f) => f.path === "many-lines.txt",
			);
			expect(manyLinesEntry?.reviewable).toEqual({
				kind: "collapsed",
				reason: "large",
			});
			expect(manyLinesEntry?.hunks).toEqual([]);

			// GET ui/file without force=1 returns too-large; with force=1 returns the full text.
			const fileNoForceRes = await uiRequest(
				app,
				`/api/v1/ui/file?snapshot=${diffBody.snapshot}&path=big.txt&side=work`,
			);
			expect(fileNoForceRes.status).toBe(200);
			expect((await fileNoForceRes.json()) as FileContent).toEqual({
				kind: "too-large",
			});

			const fileForcedRes = await uiRequest(
				app,
				`/api/v1/ui/file?snapshot=${diffBody.snapshot}&path=big.txt&side=work&force=1`,
			);
			expect(fileForcedRes.status).toBe(200);
			const forcedContent = (await fileForcedRes.json()) as FileContent;
			expect(forcedContent.kind).toBe("text");

			// GET ui/diff/file returns the hunks for big.txt from the snapshot.
			const diffFileRes = await uiRequest(
				app,
				`/api/v1/ui/diff/file?snapshot=${diffBody.snapshot}&path=big.txt`,
			);
			expect(diffFileRes.status).toBe(200);
			const loaded = (await diffFileRes.json()) as DiffFileResponse;
			expect(loaded.path).toBe("big.txt");
			expect(loaded.reviewable).toEqual({ kind: "ok" });
			expect(loaded.hunks.length).toBeGreaterThan(0);

			const firstLine = loaded.hunks[0]?.lines[0];
			expect(firstLine?.kind).toBe("add");
			if (firstLine === undefined || firstLine.newNo === undefined) {
				return;
			}

			// Creating a Line Thread on the loaded 2 MB file succeeds and relocates cleanly.
			const threadRes = await uiRequest(app, "/api/v1/ui/threads", {
				method: "POST",
				body: {
					kind: "line",
					base: diffBody.base,
					path: "big.txt",
					side: "work",
					start: firstLine.newNo,
					end: firstLine.newNo,
					snapshot: [firstLine.text],
					contextBefore: [],
					contextAfter: [],
					body: "Comment on large file",
				},
			});
			expect(threadRes.status).toBe(201);
			const created = (await threadRes.json()) as ThreadDto;
			expect(created.kind).toBe("line");
			if (created.kind === "line") {
				expect(created.curPath).toBe("big.txt");
				expect(created.curStart).toBe(1);
				expect(created.outdated).toBe(false);
			}
		});
	});

	it("collapses package-lock.json and bun.lock as lockfile and generated patterns as generated", async () => {
		// Setup: a repo with package-lock.json, bun.lock, and a generated protobuf file.
		// Expect: lockfiles are collapsed/lockfile, generated files are collapsed/generated, all with empty hunks.
		const repo = trackRepo(
			await makeRepo({
				commits: [{ message: "init", files: { "index.ts": "export {};\n" } }],
			}),
		);
		const dataDir = await makeTempDir("lcr-lockgen-data-");

		await repo.writeFile("package-lock.json", '{"lockfileVersion": 3}\n');
		await repo.writeFile("bun.lock", '{\n  "lockfileVersion": 1\n}\n');
		await repo.writeFile(
			"proto/api.pb.go",
			"// Code generated by protoc-gen-go.\npackage proto\n",
		);
		await repo.writeFile("dist/bundle.min.js", "console.log(1);\n");

		await assertRepoUntouched(repo, async () => {
			const workspace = await resolveWorkspace(repo.dir);
			const vcs = await createGitVcs(workspace, dataDir);
			const base = await vcs.currentBase();
			const snap = await vcs.sync(base);

			expect(snap.untrackedOverflow).toBe(false);
			expect(snap.diff.kind).toBe("ok");
			if (snap.diff.kind !== "ok") {
				return;
			}

			const byPath = new Map(snap.diff.files.map((f) => [f.path, f]));
			expect(byPath.get("package-lock.json")?.reviewable).toEqual({
				kind: "collapsed",
				reason: "lockfile",
			});
			expect(byPath.get("package-lock.json")?.hunks).toEqual([]);
			expect(byPath.get("bun.lock")?.reviewable).toEqual({
				kind: "collapsed",
				reason: "lockfile",
			});
			expect(byPath.get("bun.lock")?.hunks).toEqual([]);
			expect(byPath.get("proto/api.pb.go")?.reviewable).toEqual({
				kind: "collapsed",
				reason: "generated",
			});
			expect(byPath.get("proto/api.pb.go")?.hunks).toEqual([]);
			expect(byPath.get("dist/bundle.min.js")?.reviewable).toEqual({
				kind: "collapsed",
				reason: "generated",
			});
			expect(byPath.get("dist/bundle.min.js")?.hunks).toEqual([]);
		});
	});

	it("sets untrackedOverflow when 5,001 untracked files exist and returns within a few seconds", async () => {
		// Setup: a repo with MAX_UNTRACKED + 1 (5,001) untracked files spread across subdirectories.
		// Expect: GET ui/diff stops before git add -A, returns untrackedOverflow: true in < 5s,
		//   and leaves the repository untouched.
		const repo = trackRepo(
			await makeRepo({
				commits: [{ message: "init", files: { "seed.txt": "seed\n" } }],
			}),
		);
		const dataDir = await makeTempDir("lcr-overflow-data-");

		const totalFiles = MAX_UNTRACKED + 1;
		const bucketCount = 25;
		const bucketDirs = Array.from({ length: bucketCount }, (_, i) =>
			path.join(repo.dir, "untracked", `b${i}`),
		);
		await Promise.all(bucketDirs.map((dir) => mkdir(dir, { recursive: true })));

		const batchSize = 250;
		for (let start = 0; start < totalFiles; start += batchSize) {
			const end = Math.min(start + batchSize, totalFiles);
			const writes: Promise<void>[] = [];
			for (let i = start; i < end; i += 1) {
				const dir = bucketDirs[i % bucketCount];
				if (dir !== undefined) {
					writes.push(writeFile(path.join(dir, `f${i}.txt`), "x"));
				}
			}
			await Promise.all(writes);
		}

		await assertRepoUntouched(repo, async () => {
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
				ui: { kind: "dir", dir: dataDir },
				log: () => undefined,
			});

			const startedAt = Date.now();
			const res = await uiRequest(app, "/api/v1/ui/diff");
			const elapsedMs = Date.now() - startedAt;

			expect(res.status).toBe(200);
			const body = (await res.json()) as DiffResponse;
			expect(body.untrackedOverflow).toBe(true);
			expect(body.diff).toEqual({ kind: "ok", files: [] });
			expect(elapsedMs).toBeLessThan(5_000);
		});
	});
});
