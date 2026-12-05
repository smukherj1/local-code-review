import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { Hono } from "hono";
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
import { openStore } from "../../src/server/storage/index.js";
import {
	API_PREFIX,
	CompleteReviewResponseSchema,
	ErrorBody,
	ReviewerStateResponseSchema,
	SubmitResponseSchema,
	ThreadDtoSchema,
} from "../../src/shared/index.js";
import { TEST_CLI_PATH } from "../helpers/build-cli.js";
import {
	runCliProcess,
	type ServerProcess,
	startServerProcess,
} from "../helpers/cli-process.js";
import { assertRepoUntouched, makeRepo } from "../helpers/git-repo.js";

const execFileAsync = promisify(execFile);

const TOKEN = "status-complete-test-token";
const PORT = 43211;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://${HOST}`;
const COOKIE = `lcr_${PORT}=${TOKEN}`;

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
	while (cleanups.length > 0) {
		const fn = cleanups.pop();
		if (fn !== undefined) {
			await fn();
		}
	}
});

/**
 * Sets up an in-process Hono app backed by a real SQLite Store and real git repository.
 */
async function setupAppFixture() {
	const repo = await makeRepo({
		commits: [
			{
				message: "initial",
				files: { "src/a.ts": "const a = 1;\nconst b = 2;\n" },
			},
		],
		files: {
			"src/a.ts": "const a = 10;\nconst b = 20;\n",
		},
	});
	cleanups.push(() => repo.cleanup());

	const dataDir = await mkdtemp(path.join(tmpdir(), "lcr-m12-data-"));
	cleanups.push(() => rm(dataDir, { recursive: true, force: true }));

	const workspace = await resolveWorkspace(repo.dir);
	const store = await openStore(dataDir);
	cleanups.push(async () => {
		store.close();
	});

	const vcs = await createGitVcs(workspace, dataDir);
	const bus = createEventBus();
	const review = createReviewService({ store, vcs, bus });
	const app = createApp({
		token: TOKEN,
		port: PORT,
		ui: { kind: "dir", dir: path.join(dataDir, "no-ui") },
		log: () => undefined,
		services: {
			health: () => ({ workspace: workspace.path, version: "0.0.1", pid: 1 }),
			shutdown: async () => undefined,
			review,
			bus,
		},
	});

	return { repo, dataDir, store, vcs, review, app };
}

/** Sends a cookie-authenticated Reviewer request to `app`. */
function uiRequest(
	app: Hono,
	method: "GET" | "POST" | "PUT" | "DELETE",
	route: string,
	body?: unknown,
): Promise<Response> {
	const headers: Record<string, string> = {
		host: HOST,
		cookie: COOKIE,
	};
	let serialized: string | undefined;
	if (method !== "GET") {
		headers.origin = ORIGIN;
	}
	if (body !== undefined) {
		headers["content-type"] = "application/json";
		serialized = JSON.stringify(body);
	}
	return Promise.resolve(
		app.request(`http://${HOST}${API_PREFIX}/ui${route}`, {
			method,
			headers,
			body: serialized,
		}),
	);
}

describe("status changes and Complete Review [integration]", () => {
	it("keeps a pending resolve invisible to pending until Submit, then resolves on Submit", async () => {
		// Setup: a submitted Workspace Thread waiting on the Author.
		// Action: Reviewer drafts a pending resolve (`PUT ui/threads/:id/pending-status`),
		// checks `author.pending()`, then calls `POST ui/submit`.
		// Expect: before Submit the Thread is still Open and visible in `author.pending()`;
		// after Submit the Thread is Resolved by the Reviewer and `author.pending()` reports `all-resolved`.
		const { repo, app, review } = await setupAppFixture();

		await assertRepoUntouched(repo, async () => {
			const created = await review.reviewer.createThread({
				kind: "workspace",
				body: "Please double-check this.",
			});
			review.reviewer.submit();

			const putRes = await uiRequest(
				app,
				"PUT",
				`/threads/${created.id}/pending-status`,
				{ change: "resolve" },
			);
			expect(putRes.status).toBe(200);
			const drafted = ThreadDtoSchema.parse(await putRes.json());
			expect(drafted.status).toBe("open");
			expect(drafted.pendingStatus).toBe("resolve");

			// Pending resolve is a Draft and must remain invisible to Authors until Submit.
			const pendingBefore = await review.author.pending();
			expect(pendingBefore.kind).toBe("items");
			if (pendingBefore.kind === "items") {
				expect(pendingBefore.threads).toHaveLength(1);
				expect(pendingBefore.threads[0]?.status).toBe("open");
			}

			const submitRes = await uiRequest(app, "POST", "/submit");
			expect(submitRes.status).toBe(200);
			const submitted = SubmitResponseSchema.parse(await submitRes.json());
			expect(submitted.submitted).toBe(0);
			expect(submitted.statusChanges).toEqual({ applied: 1, skipped: 0 });

			const state = review.reviewer.getState();
			expect(state.threads[0]?.status).toBe("resolved");
			expect(state.threads[0]?.pendingStatus).toBeNull();
			expect(state.threads[0]?.resolvedByRole).toBe("reviewer");
			expect(state.threads[0]?.resolvedAt).not.toBeNull();

			const pendingAfter = await review.author.pending();
			expect(pendingAfter).toEqual({ kind: "empty", reason: "all-resolved" });
		});
	});

	it("skips a pending resolve on Submit when the agent resolved first and keeps the agent as resolver", async () => {
		// Setup: a submitted Thread where the Reviewer drafts a pending resolve, then the Author
		// resolves the Thread first with label "claude-code".
		// Action: Reviewer calls Submit.
		// Expect: Submit succeeds with `statusChanges: { applied: 0, skipped: 1 }`, clears
		// `pendingStatus`, and preserves the Author ("claude-code") and original `resolvedAt` (ST4).
		const { repo, review } = await setupAppFixture();

		await assertRepoUntouched(repo, async () => {
			const thread = await review.reviewer.createThread({
				kind: "workspace",
				body: "Please clean up.",
			});
			review.reviewer.submit();

			review.reviewer.setPendingStatus(thread.id, "resolve");
			const authorResolved = await review.author.resolve(
				thread.id,
				"claude-code",
				"Cleaned up.",
			);
			expect(authorResolved.changed).toBe(true);

			const beforeSubmit = review.reviewer.getState().threads[0];
			const originalResolvedAt = beforeSubmit?.resolvedAt;
			expect(originalResolvedAt).not.toBeNull();

			const submitResult = review.reviewer.submit();
			expect(submitResult.statusChanges).toEqual({ applied: 0, skipped: 1 });

			const afterSubmit = review.reviewer.getState().threads[0];
			expect(afterSubmit?.status).toBe("resolved");
			expect(afterSubmit?.pendingStatus).toBeNull();
			expect(afterSubmit?.resolvedByRole).toBe("author");
			expect(afterSubmit?.resolvedByLabel).toBe("claude-code");
			expect(afterSubmit?.resolvedAt).toBe(originalResolvedAt);
		});
	});

	it("returns 409 invalid-state when drafting a pending status change on a never-submitted Thread", async () => {
		// Setup: a newly created Draft Thread that has never been Submitted.
		// Action: `PUT ui/threads/:id/pending-status { change: "resolve" }`.
		// Expect: 409 with `error.code === "invalid-state"`.
		const { repo, app, review } = await setupAppFixture();

		await assertRepoUntouched(repo, async () => {
			const draftThread = await review.reviewer.createThread({
				kind: "workspace",
				body: "Draft only.",
			});

			const res = await uiRequest(
				app,
				"PUT",
				`/threads/${draftThread.id}/pending-status`,
				{ change: "resolve" },
			);
			expect(res.status).toBe(409);
			const body = ErrorBody.parse(await res.json());
			expect(body.error.code).toBe("invalid-state");

			// Also verify DELETE pending-status clears a valid pending change cleanly.
			review.reviewer.submit();
			const putOk = await uiRequest(
				app,
				"PUT",
				`/threads/${draftThread.id}/pending-status`,
				{ change: "resolve" },
			);
			expect(putOk.status).toBe(200);

			const delOk = await uiRequest(
				app,
				"DELETE",
				`/threads/${draftThread.id}/pending-status`,
			);
			expect(delOk.status).toBe(200);
			const cleared = ThreadDtoSchema.parse(await delOk.json());
			expect(cleared.pendingStatus).toBeNull();
		});
	});

	it("returns 409 open-threads without confirmation, completes with confirm, keeps rows in lcr.db, and reports no-active-review to CLI", async () => {
		// Setup: real `lcr` server child process in a temp repo with 2 Open Threads (1 submitted
		// + 1 Draft reply, 1 Draft Thread).
		// Action:
		//   1. `POST ui/review/complete { confirm: false }`.
		//   2. `POST ui/review/complete { confirm: true }`.
		//   3. Inspect `GET ui/state`, `lcr.db`, and `lcr agent pending`.
		// Expect:
		//   1. 409 `open-threads` carrying `openThreadIds: [1, 2]` and `draftCount: 2`.
		//   2. 200 with `{ reviewId, completedAt }`.
		//   3. `GET ui/state` returns `review: null`, the Completed Review's rows remain in `lcr.db`,
		//      and `lcr agent pending` exits 0 reporting no active Review.
		const repo = await makeRepo({
			commits: [
				{
					message: "initial",
					files: { "src/a.ts": "const a = 1;\n" },
				},
			],
			files: {
				"src/a.ts": "const a = 2;\n",
			},
		});
		cleanups.push(() => repo.cleanup());

		const xdg = await mkdtemp(path.join(tmpdir(), "lcr-m12-xdg-"));
		cleanups.push(() => rm(xdg, { recursive: true, force: true }));
		const env = { ...process.env, XDG_DATA_HOME: xdg };

		let server: ServerProcess | undefined;
		try {
			server = await startServerProcess(TEST_CLI_PATH, { cwd: repo.dir, env });
			const url = new URL(server.url);
			const token = url.searchParams.get("t");
			expect(token).not.toBeNull();
			const baseUrl = `${url.protocol}//${url.host}`;
			const cookie = `lcr_${url.port}=${token}`;

			const postUi = async (route: string, body?: unknown) =>
				fetch(`${baseUrl}${API_PREFIX}/ui${route}`, {
					method: "POST",
					headers: {
						cookie,
						origin: baseUrl,
						...(body !== undefined
							? { "content-type": "application/json" }
							: {}),
					},
					body: body !== undefined ? JSON.stringify(body) : undefined,
				});

			await assertRepoUntouched(repo, async () => {
				// Create Thread #1 and submit it, then add a Draft reply on #1 and a Draft Thread #2.
				const t1Res = await postUi("/threads", {
					kind: "workspace",
					body: "First thread.",
				});
				expect(t1Res.status).toBe(201);
				expect((await postUi("/submit")).status).toBe(200);
				expect(
					(
						await postUi("/threads/1/comments", {
							body: "Unsubmitted draft reply.",
						})
					).status,
				).toBe(201);
				expect(
					(
						await postUi("/threads", {
							kind: "workspace",
							body: "Unsubmitted second thread.",
						})
					).status,
				).toBe(201);

				// 1. Complete without confirm -> 409 open-threads with list and draftCount.
				const unconfirmed = await postUi("/review/complete", {
					confirm: false,
				});
				expect(unconfirmed.status).toBe(409);
				const errorBody = ErrorBody.parse(await unconfirmed.json());
				expect(errorBody.error.code).toBe("open-threads");
				expect(errorBody.error.openThreadIds).toEqual([1, 2]);
				expect(errorBody.error.draftCount).toBe(2);

				// 2. Complete with confirm -> 200.
				const confirmed = await postUi("/review/complete", { confirm: true });
				expect(confirmed.status).toBe(200);
				const completed = CompleteReviewResponseSchema.parse(
					await confirmed.json(),
				);
				expect(completed.completedAt).toBeGreaterThan(0);

				// 3. `GET ui/state` returns `review: null`.
				const stateRes = await fetch(`${baseUrl}${API_PREFIX}/ui/state`, {
					headers: { cookie },
				});
				expect(stateRes.status).toBe(200);
				const state = ReviewerStateResponseSchema.parse(await stateRes.json());
				expect(state.review).toBeNull();
				expect(state.threads).toEqual([]);

				// 4. `lcr agent pending --json` reports `no-active-review`.
				const pendingCli = await runCliProcess(
					TEST_CLI_PATH,
					["agent", "pending", "--json"],
					{ cwd: repo.dir, env },
				);
				expect(pendingCli.exitCode).toBe(0);
				expect(JSON.parse(pendingCli.stdout)).toEqual({
					kind: "empty",
					reason: "no-active-review",
				});

				// 5. Completed Review and its Threads/Drafts are still preserved in `lcr.db` (R3, R4).
				const workspace = await resolveWorkspace(repo.dir);
				const dataDir = workspaceDataDir(workspace, env);
				const store = await openStore(dataDir);
				try {
					const storedReview = store.getReview(completed.reviewId);
					expect(storedReview?.completedAt).toBe(completed.completedAt);
					const storedThreads = store.listThreads(completed.reviewId);
					expect(storedThreads.map((t) => t.id)).toEqual([1, 2]);
					const storedComments = store.listCommentsByReview(completed.reviewId);
					expect(
						storedComments.filter((c) => c.state === "draft"),
					).toHaveLength(2);
				} finally {
					store.close();
				}
			});
		} finally {
			if (server !== undefined) {
				await runCliProcess(TEST_CLI_PATH, ["server", "stop"], {
					cwd: repo.dir,
					env,
				}).catch(() => undefined);
				await server.exited.catch(() => undefined);
			}
		}
	});

	it("starts a new Review pinned to current HEAD after completion and continues the Thread id sequence", async () => {
		// Setup: a repo where Review 1 starts on commit 1 (Thread #1), then Review 1 is completed.
		// Then a second commit is made on disk so `HEAD` advances.
		// Action: create a new Thread after completion.
		// Expect: a new Review starts pinned to the new `HEAD` SHA, and the new Thread gets id #2.
		const { repo, review, vcs } = await setupAppFixture();

		const head1 = await vcs.currentBase();
		const firstThread = await review.reviewer.createThread({
			kind: "workspace",
			body: "Review 1 thread.",
		});
		expect(firstThread.id).toBe(1);
		expect(review.reviewer.getState().review?.baseSha).toBe(head1);

		review.reviewer.completeReview(true);
		expect(review.reviewer.getState().review).toBeNull();

		// Advance HEAD in the repo outside lcr (simulating the developer committing between Reviews).
		await writeFile(path.join(repo.dir, "src/b.ts"), "export const b = 1;\n");
		await execFileAsync("git", ["add", "src/b.ts"], { cwd: repo.dir });
		await execFileAsync("git", ["commit", "-m", "second commit"], {
			cwd: repo.dir,
		});

		const head2 = await vcs.currentBase();
		expect(head2).not.toBe(head1);

		await assertRepoUntouched(repo, async () => {
			const secondThread = await review.reviewer.createThread({
				kind: "workspace",
				body: "Review 2 thread.",
			});
			expect(secondThread.id).toBe(2);

			const nextState = review.reviewer.getState();
			expect(nextState.review).not.toBeNull();
			expect(nextState.review?.baseSha).toBe(head2);
		});
	});
});
