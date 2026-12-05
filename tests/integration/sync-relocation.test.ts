import { mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	createGitVcs,
	resolveWorkspace,
} from "../../src/server/io/vcs/index.js";
import {
	createEventBus,
	createReviewService,
} from "../../src/server/services/index.js";
import { openStore } from "../../src/server/storage/index.js";
import {
	API_PREFIX,
	AuthorPendingResponseSchema,
	type CreateThreadRequest,
	type ThreadDto,
} from "../../src/shared/index.js";
import { TEST_CLI_PATH } from "../helpers/build-cli.js";
import {
	runCliProcess,
	type ServerProcess,
	startServerProcess,
} from "../helpers/cli-process.js";
import {
	assertRepoUntouched,
	makeRepo,
	type RepoHandle,
} from "../helpers/git-repo.js";

const cliPath = TEST_CLI_PATH;
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
	while (cleanups.length > 0) {
		const fn = cleanups.pop();
		if (fn !== undefined) {
			await fn();
		}
	}
});

/** Builds a 15-line numbered TypeScript file for clear line-number assertions. */
function makeNumberedFile(prefix = "line"): string {
	return `${Array.from({ length: 15 }, (_, idx) => `export const ${prefix}${idx + 1} = ${idx + 1};`).join("\n")}\n`;
}

/**
 * Sets up a real git repo, real SQLite Store, real Git Vcs, EventBus, and ReviewService.
 */
async function setupServiceFixture(files: Readonly<Record<string, string>>) {
	const repo = await makeRepo({
		commits: [{ message: "initial", files }],
	});
	cleanups.push(() => repo.cleanup());

	const dataDir = await mkdtemp(path.join(tmpdir(), "lcr-reloc-svc-"));
	cleanups.push(() => rm(dataDir, { recursive: true, force: true }));

	const workspace = await resolveWorkspace(repo.dir);
	const store = await openStore(dataDir);
	cleanups.push(async () => {
		store.close();
	});

	const vcs = await createGitVcs(workspace, dataDir);
	const bus = createEventBus();
	const service = createReviewService({ store, vcs, bus });
	const baseSha = (await repo.git(["rev-parse", "HEAD"])).trim();

	return { repo, store, vcs, service, baseSha };
}

/**
 * Starts a real `lcr` server child process against a temp repo for CLI `lcr agent pending` tests.
 */
async function startServerFixture(
	files: Readonly<Record<string, string>>,
): Promise<{
	readonly repo: RepoHandle;
	readonly env: NodeJS.ProcessEnv;
	readonly server: ServerProcess;
	readonly baseSha: string;
	readonly origin: string;
	readonly cookie: string;
}> {
	const repo = await makeRepo({
		commits: [{ message: "initial", files }],
	});
	cleanups.push(() => repo.cleanup());

	const dataHome = await mkdtemp(path.join(tmpdir(), "lcr-reloc-xdg-"));
	cleanups.push(() => rm(dataHome, { recursive: true, force: true }));
	const env: NodeJS.ProcessEnv = { ...process.env, XDG_DATA_HOME: dataHome };

	const server = await startServerProcess(cliPath, { cwd: repo.dir, env });
	cleanups.push(async () => {
		await runCliProcess(cliPath, ["server", "stop"], { cwd: repo.dir, env });
		await server.exited;
	});

	const baseSha = (await repo.git(["rev-parse", "HEAD"])).trim();
	const origin = `http://127.0.0.1:${server.port}`;
	const cookie = `lcr_${server.port}=${server.token}`;
	return { repo, env, server, baseSha, origin, cookie };
}

/** Calls a Reviewer `ui/*` endpoint on the running server using cookie auth. */
async function uiPost<T>(
	fixture: { readonly origin: string; readonly cookie: string },
	routePath: string,
	body?: unknown,
): Promise<T> {
	const headers: Record<string, string> = {
		cookie: fixture.cookie,
		origin: fixture.origin,
	};
	if (body !== undefined) {
		headers["content-type"] = "application/json";
	}
	const response = await fetch(`${fixture.origin}${API_PREFIX}${routePath}`, {
		method: "POST",
		headers,
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	if (!response.ok) {
		throw new Error(
			`UI POST ${routePath} failed (${response.status}): ${await response.text()}`,
		);
	}
	return (await response.json()) as T;
}

describe("Sync and anchor relocation [integration]", () => {
	it("relocates a submitted Thread from line 10 to line 15 in `lcr agent pending` without a UI Reload", async () => {
		// Setup: start a real server on a 15-line file; Reviewer submits a Thread on line 10.
		// Then the agent inserts 5 lines at the top of the file on disk without any UI Reload.
		// Expect: `lcr agent pending` syncs, relocates the Thread to line 15, and prints matching code.
		const initialContent = makeNumberedFile();
		const fixture = await startServerFixture({ "src/main.ts": initialContent });

		const threadInput: CreateThreadRequest = {
			kind: "line",
			base: fixture.baseSha,
			path: "src/main.ts",
			basePath: "src/main.ts",
			side: "work",
			start: 10,
			end: 10,
			snapshot: ["export const line10 = 10;"],
			contextBefore: [
				"export const line7 = 7;",
				"export const line8 = 8;",
				"export const line9 = 9;",
			],
			contextAfter: [
				"export const line11 = 11;",
				"export const line12 = 12;",
				"export const line13 = 13;",
			],
			body: "Rename line10 for clarity.",
		};

		await assertRepoUntouched(fixture.repo, async () => {
			await uiPost<ThreadDto>(fixture, "/ui/threads", threadInput);
			await uiPost(fixture, "/ui/submit");
		});

		// Agent inserts 5 lines above line 10 on disk; no UI Reload is called.
		const inserted = [
			"// header 1",
			"// header 2",
			"// header 3",
			"// header 4",
			"// header 5",
		].join("\n");
		await fixture.repo.writeFile(
			"src/main.ts",
			`${inserted}\n${initialContent}`,
		);

		await assertRepoUntouched(fixture.repo, async () => {
			const jsonRes = await runCliProcess(
				cliPath,
				["agent", "pending", "--json"],
				{ cwd: fixture.repo.dir, env: fixture.env },
			);
			expect(jsonRes.exitCode).toBe(0);
			const parsed = AuthorPendingResponseSchema.parse(
				JSON.parse(jsonRes.stdout),
			);
			expect(parsed.kind).toBe("items");
			if (parsed.kind === "items") {
				expect(parsed.threads).toHaveLength(1);
				const thread = parsed.threads[0];
				expect(thread?.anchor).toEqual({
					path: "src/main.ts",
					side: "work",
					start: 15,
					end: 15,
				});
				expect(thread?.outdated).toBe(false);
				expect(thread?.code).toEqual({
					before: [
						"export const line7 = 7;",
						"export const line8 = 8;",
						"export const line9 = 9;",
					],
					lines: ["export const line10 = 10;"],
					after: [
						"export const line11 = 11;",
						"export const line12 = 12;",
						"export const line13 = 13;",
					],
				});
			}

			const textRes = await runCliProcess(cliPath, ["agent", "pending"], {
				cwd: fixture.repo.dir,
				env: fixture.env,
			});
			expect(textRes.exitCode).toBe(0);
			expect(textRes.stdout).toContain("src/main.ts:15");
			expect(textRes.stdout).toContain("export const line10 = 10;");
		});
	});

	it("relocates a Thread created from a stale diff to its current lines, or marks it Outdated if deleted", async () => {
		// Setup: load `getDiff()`, then edit `src/main.ts` on disk (shifting line 10 down by 3 lines
		// and deleting line 12). Then create two Threads using the stale diff's original line numbers.
		// Expect: the first Thread's `curStart`/`curEnd` immediately relocate to 13..13 (not outdated);
		// the second Thread (whose line was deleted) is immediately marked `outdated: true`.
		const initialContent = makeNumberedFile();
		const { repo, service, baseSha } = await setupServiceFixture({
			"src/main.ts": initialContent,
		});

		const loadedDiff = await assertRepoUntouched(repo, () =>
			service.reviewer.getDiff(),
		);
		expect(loadedDiff.base).toBe(baseSha);

		// Edit file on disk after the diff was loaded: insert 3 lines at top and delete line 12.
		const originalLines = initialContent.trimEnd().split("\n");
		const editedLines = [
			"// added 1",
			"// added 2",
			"// added 3",
			...originalLines.filter((line) => line !== "export const line12 = 12;"),
		];
		await repo.writeFile("src/main.ts", `${editedLines.join("\n")}\n`);

		await assertRepoUntouched(repo, async () => {
			const movedThread = await service.reviewer.createThread({
				kind: "line",
				base: loadedDiff.base,
				path: "src/main.ts",
				basePath: "src/main.ts",
				side: "work",
				start: 10,
				end: 10,
				snapshot: ["export const line10 = 10;"],
				contextBefore: [
					"export const line7 = 7;",
					"export const line8 = 8;",
					"export const line9 = 9;",
				],
				contextAfter: [
					"export const line11 = 11;",
					"export const line12 = 12;",
					"export const line13 = 13;",
				],
				body: "Comment on shifted line",
			});

			expect(movedThread.kind).toBe("line");
			if (movedThread.kind === "line") {
				// Original anchor preserves what the Reviewer clicked; cur_* reflects current disk.
				expect(movedThread.start).toBe(10);
				expect(movedThread.end).toBe(10);
				expect(movedThread.curStart).toBe(13);
				expect(movedThread.curEnd).toBe(13);
				expect(movedThread.outdated).toBe(false);
			}

			const deletedLineThread = await service.reviewer.createThread({
				kind: "line",
				base: loadedDiff.base,
				path: "src/main.ts",
				basePath: "src/main.ts",
				side: "work",
				start: 12,
				end: 12,
				snapshot: ["export const line12 = 12;"],
				contextBefore: [
					"export const line9 = 9;",
					"export const line10 = 10;",
					"export const line11 = 11;",
				],
				contextAfter: [
					"export const line13 = 13;",
					"export const line14 = 14;",
					"export const line15 = 15;",
				],
				body: "Comment on deleted line",
			});

			expect(deletedLineThread.kind).toBe("line");
			if (deletedLineThread.kind === "line") {
				expect(deletedLineThread.outdated).toBe(true);
				expect(deletedLineThread.curStart).toBe(12);
				expect(deletedLineThread.curEnd).toBe(12);
			}

			const refreshedDiff = await service.reviewer.getDiff();
			expect(refreshedDiff.positions[String(movedThread.id)]).toEqual({
				path: "src/main.ts",
				start: 13,
				end: 13,
				outdated: false,
			});
			expect(refreshedDiff.positions[String(deletedLineThread.id)]).toEqual({
				path: "src/main.ts",
				start: 12,
				end: 12,
				outdated: true,
			});
		});
	});

	it("shows an Outdated Thread's snapshot and note in `pending`, then clears Outdated when lines are restored", async () => {
		// Setup: Reviewer submits a Thread on line 5; the anchored line is then removed on disk.
		// Expect: `lcr agent pending` shows the Outdated note and original snapshot.
		// After restoring the original line, the next `lcr agent pending` clears `outdated` and
		// returns live `{ before, lines, after }` code again.
		const initialContent = makeNumberedFile();
		const fixture = await startServerFixture({ "src/main.ts": initialContent });

		await assertRepoUntouched(fixture.repo, async () => {
			await uiPost<ThreadDto>(fixture, "/ui/threads", {
				kind: "line",
				base: fixture.baseSha,
				path: "src/main.ts",
				basePath: "src/main.ts",
				side: "work",
				start: 5,
				end: 5,
				snapshot: ["export const line5 = 5;"],
				contextBefore: [
					"export const line2 = 2;",
					"export const line3 = 3;",
					"export const line4 = 4;",
				],
				contextAfter: [
					"export const line6 = 6;",
					"export const line7 = 7;",
					"export const line8 = 8;",
				],
				body: "Keep line5.",
			} satisfies CreateThreadRequest);
			await uiPost(fixture, "/ui/submit");
		});

		// Delete line 5 so the Thread becomes Outdated.
		const withoutLine5 = initialContent.replace(
			"export const line5 = 5;\n",
			"",
		);
		await fixture.repo.writeFile("src/main.ts", withoutLine5);

		await assertRepoUntouched(fixture.repo, async () => {
			const outdatedText = await runCliProcess(cliPath, ["agent", "pending"], {
				cwd: fixture.repo.dir,
				env: fixture.env,
			});
			expect(outdatedText.exitCode).toBe(0);
			expect(outdatedText.stdout).toMatch(/outdated/i);
			expect(outdatedText.stdout).toContain("export const line5 = 5;");

			const outdatedJson = await runCliProcess(
				cliPath,
				["agent", "pending", "--json"],
				{ cwd: fixture.repo.dir, env: fixture.env },
			);
			expect(outdatedJson.exitCode).toBe(0);
			const parsed = AuthorPendingResponseSchema.parse(
				JSON.parse(outdatedJson.stdout),
			);
			expect(parsed.kind).toBe("items");
			if (parsed.kind === "items") {
				expect(parsed.threads[0]?.outdated).toBe(true);
				expect(parsed.threads[0]?.code).toEqual({
					snapshot: ["export const line5 = 5;"],
				});
			}
		});

		// Restore line 5; the next sync clears the Outdated flag.
		await fixture.repo.writeFile("src/main.ts", initialContent);

		await assertRepoUntouched(fixture.repo, async () => {
			const restoredJson = await runCliProcess(
				cliPath,
				["agent", "pending", "--json"],
				{ cwd: fixture.repo.dir, env: fixture.env },
			);
			expect(restoredJson.exitCode).toBe(0);
			const parsed = AuthorPendingResponseSchema.parse(
				JSON.parse(restoredJson.stdout),
			);
			expect(parsed.kind).toBe("items");
			if (parsed.kind === "items") {
				expect(parsed.threads[0]?.outdated).toBe(false);
				expect(parsed.threads[0]?.anchor).toEqual({
					path: "src/main.ts",
					side: "work",
					start: 5,
					end: 5,
				});
				expect(parsed.threads[0]?.code).toEqual({
					before: [
						"export const line2 = 2;",
						"export const line3 = 3;",
						"export const line4 = 4;",
					],
					lines: ["export const line5 = 5;"],
					after: [
						"export const line6 = 6;",
						"export const line7 = 7;",
						"export const line8 = 8;",
					],
				});
			}
		});
	});

	it("relocates a Thread anchored in `a.ts` to `c.ts` across `git mv a.ts b.ts` followed by plain `mv b.ts c.ts`", async () => {
		// Setup: commit `a.ts`, create and submit a Thread anchored in `a.ts` (and a second Thread
		// created after `git mv a.ts b.ts` without supplying `basePath` so it resolves from the
		// loaded diff's rename map). Then run a plain filesystem `mv b.ts c.ts` (untracked path).
		// Expect: both Threads relocate to `c.ts` with `outdated: false` in `getDiff()` and `pending()`.
		const fileContent = makeNumberedFile("item");
		const { repo, service, baseSha } = await setupServiceFixture({
			"a.ts": fileContent,
		});

		const threadFromA = await assertRepoUntouched(repo, async () => {
			const created = await service.reviewer.createThread({
				kind: "line",
				base: baseSha,
				path: "a.ts",
				basePath: "a.ts",
				side: "work",
				start: 6,
				end: 6,
				snapshot: ["export const item6 = 6;"],
				contextBefore: [
					"export const item3 = 3;",
					"export const item4 = 4;",
					"export const item5 = 5;",
				],
				contextAfter: [
					"export const item7 = 7;",
					"export const item8 = 8;",
					"export const item9 = 9;",
				],
				body: "Thread started on a.ts",
			});
			service.reviewer.submit();
			return created;
		});

		// Step 1: staged rename `git mv a.ts b.ts`.
		await repo.git(["mv", "a.ts", "b.ts"]);

		const threadFromB = await assertRepoUntouched(repo, async () => {
			// Load diff after `git mv a.ts b.ts`, then create a Thread on `b.ts` omitting `basePath`
			// so ReviewService fills `basePath` from the loaded diff's rename map (`"a.ts"`).
			const diffAfterGitMv = await service.reviewer.getDiff();
			expect(diffAfterGitMv.positions[String(threadFromA.id)]).toEqual({
				path: "b.ts",
				start: 6,
				end: 6,
				outdated: false,
			});

			const created = await service.reviewer.createThread({
				kind: "line",
				base: baseSha,
				path: "b.ts",
				side: "work",
				start: 8,
				end: 8,
				snapshot: ["export const item8 = 8;"],
				contextBefore: [
					"export const item5 = 5;",
					"export const item6 = 6;",
					"export const item7 = 7;",
				],
				contextAfter: [
					"export const item9 = 9;",
					"export const item10 = 10;",
					"export const item11 = 11;",
				],
				body: "Thread started on b.ts after git mv",
			});
			expect(created.kind).toBe("line");
			if (created.kind === "line") {
				expect(created.basePath).toBe("a.ts");
			}
			service.reviewer.submit();
			return created;
		});

		// Step 2: plain filesystem `mv b.ts c.ts` (untracked path, index still thinks `b.ts`).
		await rename(path.join(repo.dir, "b.ts"), path.join(repo.dir, "c.ts"));

		await assertRepoUntouched(repo, async () => {
			const diff = await service.reviewer.getDiff();
			expect(diff.positions[String(threadFromA.id)]).toEqual({
				path: "c.ts",
				start: 6,
				end: 6,
				outdated: false,
			});
			expect(diff.positions[String(threadFromB.id)]).toEqual({
				path: "c.ts",
				start: 8,
				end: 8,
				outdated: false,
			});

			const pending = await service.author.pending();
			expect(pending.kind).toBe("items");
			if (pending.kind === "items") {
				expect(pending.threads.map((t) => t.anchor)).toEqual([
					{ path: "c.ts", side: "work", start: 6, end: 6 },
					{ path: "c.ts", side: "work", start: 8, end: 8 },
				]);
				expect(pending.threads.every((t) => !t.outdated)).toBe(true);
			}
		});
	});
});
