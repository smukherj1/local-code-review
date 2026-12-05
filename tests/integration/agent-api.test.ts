import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	resolveWorkspace,
	workspaceDataDir,
} from "../../src/server/io/vcs/index.js";
import { openStore } from "../../src/server/storage/index.js";
import {
	API_PREFIX,
	AuthorPendingResponseSchema,
	AuthorThreadSchema,
	type CreateThreadRequest,
	type ReviewerStateResponse,
	type ThreadDto,
	type UiEvent,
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

/**
 * Sets up a temp git repo, isolated `XDG_DATA_HOME`, and starts a real `lcr` server child process.
 */
async function startServerFixture(): Promise<{
	readonly repo: RepoHandle;
	readonly env: NodeJS.ProcessEnv;
	readonly server: ServerProcess;
	readonly baseSha: string;
	readonly origin: string;
	readonly cookie: string;
}> {
	const repo = await makeRepo({
		commits: [
			{
				message: "initial",
				files: {
					"src/foo.ts": [
						"export function compute(x: number): number {",
						"  const oldName = x + 1;",
						"  return oldName;",
						"}",
						"",
					].join("\n"),
				},
			},
		],
		files: {
			"src/foo.ts": [
				"export function compute(x: number): number {",
				"  const value = x + 2;",
				"  return value;",
				"}",
				"",
			].join("\n"),
		},
	});
	cleanups.push(() => repo.cleanup());

	const dataHome = await mkdtemp(path.join(tmpdir(), "lcr-agent-xdg-"));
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

/**
 * Calls a Reviewer `ui/*` endpoint on the running server using cookie auth.
 */
async function uiRequest<T>(
	fixture: { readonly origin: string; readonly cookie: string },
	method: "GET" | "POST",
	routePath: string,
	body?: unknown,
): Promise<T> {
	const headers: Record<string, string> = {
		cookie: fixture.cookie,
	};
	if (method !== "GET") {
		headers.origin = fixture.origin;
	}
	if (body !== undefined) {
		headers["content-type"] = "application/json";
	}
	const response = await fetch(`${fixture.origin}${API_PREFIX}${routePath}`, {
		method,
		headers,
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	if (!response.ok) {
		throw new Error(
			`UI request ${method} ${routePath} failed (${response.status}): ${await response.text()}`,
		);
	}
	return (await response.json()) as T;
}

/**
 * Creates a Line Thread on line 2 of `src/foo.ts` via the Reviewer API.
 */
function makeLineThreadInput(
	baseSha: string,
	body: string,
): CreateThreadRequest {
	return {
		kind: "line",
		base: baseSha,
		path: "src/foo.ts",
		basePath: "src/foo.ts",
		side: "work",
		start: 2,
		end: 2,
		snapshot: ["  const value = x + 2;"],
		contextBefore: ["export function compute(x: number): number {"],
		contextAfter: ["  return value;"],
		body,
	};
}

/**
 * Opens an SSE connection to `GET /api/v1/ui/events` and collects events as they arrive.
 */
async function openUiEvents(fixture: {
	readonly origin: string;
	readonly cookie: string;
}): Promise<{
	readonly events: UiEvent[];
	readonly waitForEvent: (
		predicate: (event: UiEvent) => boolean,
		timeoutMs?: number,
	) => Promise<UiEvent>;
	readonly close: () => void;
}> {
	const controller = new AbortController();
	const response = await fetch(`${fixture.origin}${API_PREFIX}/ui/events`, {
		headers: { cookie: fixture.cookie },
		signal: controller.signal,
	});
	expect(response.status).toBe(200);
	const body = response.body;
	if (body === null) {
		throw new Error("Expected SSE response body");
	}
	const reader = body.getReader();
	const decoder = new TextDecoder();
	const events: UiEvent[] = [];
	const waiters: Array<{
		readonly predicate: (event: UiEvent) => boolean;
		readonly resolve: (event: UiEvent) => void;
	}> = [];
	let buffer = "";

	const pump = async (): Promise<void> => {
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) {
					break;
				}
				buffer += decoder.decode(value, { stream: true });
				const blocks = buffer.split("\n\n");
				buffer = blocks.pop() ?? "";
				for (const block of blocks) {
					for (const line of block.split("\n")) {
						if (!line.startsWith("data:")) {
							continue;
						}
						const event = JSON.parse(line.slice(5).trim()) as UiEvent;
						events.push(event);
						for (let i = waiters.length - 1; i >= 0; i--) {
							const waiter = waiters[i];
							if (waiter?.predicate(event)) {
								waiters.splice(i, 1);
								waiter.resolve(event);
							}
						}
					}
				}
			}
		} catch {
			// Stream closed on abort.
		}
	};
	void pump();

	return {
		events,
		waitForEvent: (predicate, timeoutMs = 5_000) => {
			const existing = events.find(predicate);
			if (existing !== undefined) {
				return Promise.resolve(existing);
			}
			return new Promise<UiEvent>((resolve, reject) => {
				const timer = setTimeout(() => {
					reject(new Error(`Timed out waiting for SSE event (${timeoutMs}ms)`));
				}, timeoutMs);
				waiters.push({
					predicate,
					resolve: (event) => {
						clearTimeout(timer);
						resolve(event);
					},
				});
			});
		},
		close: () => {
			controller.abort();
		},
	};
}

describe("Author API and lcr agent CLI [integration]", () => {
	it("prints submitted Threads with anchors, code, and Comments, and validates --json against the shared schema", async () => {
		// Setup: real server with two submitted Threads (one Line Thread, one Workspace Thread).
		// Expect: `lcr agent pending` prints both with anchors, code, and Comments; `--json`
		// validates against `AuthorPendingResponseSchema`. Repo remains untouched (C1).
		const fixture = await startServerFixture();

		await assertRepoUntouched(fixture.repo, async () => {
			await uiRequest<ThreadDto>(
				fixture,
				"POST",
				"/ui/threads",
				makeLineThreadInput(fixture.baseSha, "Rename `value` to `result`."),
			);
			await uiRequest<ThreadDto>(fixture, "POST", "/ui/threads", {
				kind: "workspace",
				body: "Add unit tests for compute().",
			});
			await uiRequest(fixture, "POST", "/ui/submit");

			const plain = await runCliProcess(cliPath, ["agent", "pending"], {
				cwd: fixture.repo.dir,
				env: fixture.env,
			});
			expect(plain.exitCode).toBe(0);
			expect(plain.stdout).toContain("Thread #1 [src/foo.ts:2]");
			expect(plain.stdout).toContain("> 2 |   const value = x + 2;");
			expect(plain.stdout).toContain("Rename `value` to `result`.");
			expect(plain.stdout).toContain("Thread #2 [workspace]");
			expect(plain.stdout).toContain("Add unit tests for compute().");

			const jsonRun = await runCliProcess(
				cliPath,
				["agent", "pending", "--json"],
				{
					cwd: fixture.repo.dir,
					env: fixture.env,
				},
			);
			expect(jsonRun.exitCode).toBe(0);
			const parsed = AuthorPendingResponseSchema.parse(
				JSON.parse(jsonRun.stdout),
			);
			expect(parsed.kind).toBe("items");
			if (parsed.kind === "items") {
				expect(parsed.threads).toHaveLength(2);
				expect(parsed.threads[0]?.code).toEqual({
					before: ["export function compute(x: number): number {"],
					lines: ["  const value = x + 2;"],
					after: ["  return value;", "}"],
				});
			}
		});
	});

	it("prints each empty reason in lcr agent pending as the Review progresses", async () => {
		// Setup: walk one Review through all four empty states:
		// 1. no-active-review -> 2. nothing-submitted -> 3. all-waiting-on-reviewer -> 4. all-resolved.
		// Expect: both plain text and `--json` report the exact reason at each step.
		const fixture = await startServerFixture();

		await assertRepoUntouched(fixture.repo, async () => {
			// 1. No active Review
			const none = await runCliProcess(
				cliPath,
				["agent", "pending", "--json"],
				{ cwd: fixture.repo.dir, env: fixture.env },
			);
			expect(none.exitCode).toBe(0);
			expect(JSON.parse(none.stdout)).toEqual({
				kind: "empty",
				reason: "no-active-review",
			});

			// 2. Active Review with only Drafts (nothing submitted)
			const thread = await uiRequest<ThreadDto>(
				fixture,
				"POST",
				"/ui/threads",
				makeLineThreadInput(fixture.baseSha, "Draft note"),
			);
			const nothingSubmitted = await runCliProcess(
				cliPath,
				["agent", "pending", "--json"],
				{ cwd: fixture.repo.dir, env: fixture.env },
			);
			expect(nothingSubmitted.exitCode).toBe(0);
			expect(JSON.parse(nothingSubmitted.stdout)).toEqual({
				kind: "empty",
				reason: "nothing-submitted",
			});

			// 3. Submitted, then Author replies -> all-waiting-on-reviewer
			await uiRequest(fixture, "POST", "/ui/submit");
			const commentRun = await runCliProcess(
				cliPath,
				["agent", "comment", String(thread.id), "Clarified the logic."],
				{ cwd: fixture.repo.dir, env: fixture.env },
			);
			expect(commentRun.exitCode).toBe(0);

			const waitingReviewer = await runCliProcess(
				cliPath,
				["agent", "pending", "--json"],
				{ cwd: fixture.repo.dir, env: fixture.env },
			);
			expect(waitingReviewer.exitCode).toBe(0);
			expect(JSON.parse(waitingReviewer.stdout)).toEqual({
				kind: "empty",
				reason: "all-waiting-on-reviewer",
			});

			// 4. Author resolves -> all-resolved
			const resolveRun = await runCliProcess(
				cliPath,
				["agent", "resolve", String(thread.id)],
				{ cwd: fixture.repo.dir, env: fixture.env },
			);
			expect(resolveRun.exitCode).toBe(0);

			const allResolved = await runCliProcess(
				cliPath,
				["agent", "pending", "--json"],
				{ cwd: fixture.repo.dir, env: fixture.env },
			);
			expect(allResolved.exitCode).toBe(0);
			expect(JSON.parse(allResolved.stdout)).toEqual({
				kind: "empty",
				reason: "all-resolved",
			});
		});
	});

	it("reads comment body from stdin, flips waiting-on to reviewer, and streams thread-changed over SSE", async () => {
		// Setup: submit one Thread and connect an SSE client to `GET ui/events`.
		// Expect: `lcr agent comment <id> -` reads stdin, updates waitingOn to `"reviewer"`,
		// drops the Thread from `pending`, and delivers `thread-changed` to the SSE client.
		const fixture = await startServerFixture();

		await assertRepoUntouched(fixture.repo, async () => {
			const thread = await uiRequest<ThreadDto>(
				fixture,
				"POST",
				"/ui/threads",
				makeLineThreadInput(fixture.baseSha, "Please explain this constant."),
			);
			await uiRequest(fixture, "POST", "/ui/submit");

			const sse = await openUiEvents(fixture);
			cleanups.push(async () => sse.close());

			const commentRun = await runCliProcess(
				cliPath,
				["agent", "comment", String(thread.id), "-"],
				{
					cwd: fixture.repo.dir,
					env: fixture.env,
					stdin: "It accounts for the 2-byte header.\n",
				},
			);
			expect(commentRun.exitCode).toBe(0);

			const event = await sse.waitForEvent(
				(e) => e.type === "thread-changed" && e.id === thread.id,
			);
			expect(event).toEqual({ type: "thread-changed", id: thread.id });

			const showRun = await runCliProcess(
				cliPath,
				["agent", "show", `#${thread.id}`, "--json"],
				{ cwd: fixture.repo.dir, env: fixture.env },
			);
			expect(showRun.exitCode).toBe(0);
			const shown = AuthorThreadSchema.parse(JSON.parse(showRun.stdout));
			expect(shown.waitingOn).toBe("reviewer");
			expect(shown.comments.at(-1)?.body).toBe(
				"It accounts for the 2-byte header.",
			);

			const pending = await runCliProcess(
				cliPath,
				["agent", "pending", "--json"],
				{ cwd: fixture.repo.dir, env: fixture.env },
			);
			expect(JSON.parse(pending.stdout)).toEqual({
				kind: "empty",
				reason: "all-waiting-on-reviewer",
			});
		});
	});

	it("resolves with #id, --as label, and -m closing Comment, is idempotent, reopens preserving waitingOn, and allows commenting on a Resolved Thread", async () => {
		// Setup: submit one Thread, then exercise resolve (#id, --as, -m), repeat resolve,
		// comment on Resolved Thread, and reopen without Comment.
		// Expect:
		// - resolve records resolver label and posts closing Comment; second resolve exits 0 reporting no change.
		// - commenting on Resolved Thread leaves it Resolved (ST3).
		// - reopen makes it Open with waitingOn decided by the latest submitted Comment (ST5: `"reviewer"`).
		const fixture = await startServerFixture();

		await assertRepoUntouched(fixture.repo, async () => {
			const thread = await uiRequest<ThreadDto>(
				fixture,
				"POST",
				"/ui/threads",
				makeLineThreadInput(fixture.baseSha, "Rename variable."),
			);
			await uiRequest(fixture, "POST", "/ui/submit");

			const firstResolve = await runCliProcess(
				cliPath,
				[
					"agent",
					"resolve",
					`#${thread.id}`,
					"--as",
					"claude-code",
					"-m",
					"Renamed in foo.ts:2",
				],
				{ cwd: fixture.repo.dir, env: fixture.env },
			);
			expect(firstResolve.exitCode).toBe(0);
			expect(firstResolve.stdout).toContain(`Resolved Thread #${thread.id}`);

			const stateAfterResolve = await uiRequest<ReviewerStateResponse>(
				fixture,
				"GET",
				"/ui/state",
			);
			const resolvedThread = stateAfterResolve.threads[0];
			expect(resolvedThread?.status).toBe("resolved");
			expect(resolvedThread?.resolvedByRole).toBe("author");
			expect(resolvedThread?.resolvedByLabel).toBe("claude-code");
			expect(resolvedThread?.comments.at(-1)?.body).toBe("Renamed in foo.ts:2");
			expect(resolvedThread?.comments.at(-1)?.label).toBe("claude-code");

			// Second resolve is idempotent: exits 0 and reports no change.
			const secondResolve = await runCliProcess(
				cliPath,
				["agent", "resolve", `#${thread.id}`],
				{ cwd: fixture.repo.dir, env: fixture.env },
			);
			expect(secondResolve.exitCode).toBe(0);
			expect(secondResolve.stdout.toLowerCase()).toContain("no change");

			// Author comment on a Resolved Thread leaves it Resolved (ST3).
			const commentOnResolved = await runCliProcess(
				cliPath,
				[
					"agent",
					"comment",
					String(thread.id),
					"Also updated the JSDoc.",
					"--as",
					"claude-code",
				],
				{ cwd: fixture.repo.dir, env: fixture.env },
			);
			expect(commentOnResolved.exitCode).toBe(0);

			const shownResolved = await runCliProcess(
				cliPath,
				["agent", "show", String(thread.id), "--json"],
				{ cwd: fixture.repo.dir, env: fixture.env },
			);
			expect(
				AuthorThreadSchema.parse(JSON.parse(shownResolved.stdout)).status,
			).toBe("resolved");

			// Reopen makes it Open; waitingOn is still `"reviewer"` (latest Comment is Author's).
			const reopenRun = await runCliProcess(
				cliPath,
				["agent", "reopen", String(thread.id)],
				{ cwd: fixture.repo.dir, env: fixture.env },
			);
			expect(reopenRun.exitCode).toBe(0);
			expect(reopenRun.stdout).toContain(`Reopened Thread #${thread.id}`);

			const shownReopened = await runCliProcess(
				cliPath,
				["agent", "show", String(thread.id), "--json"],
				{ cwd: fixture.repo.dir, env: fixture.env },
			);
			const reopened = AuthorThreadSchema.parse(
				JSON.parse(shownReopened.stdout),
			);
			expect(reopened.status).toBe("open");
			expect(reopened.waitingOn).toBe("reviewer");
		});
	});

	it("returns not-found for a never-submitted Thread and completed-Review error for a Completed Review Thread", async () => {
		// Setup:
		// 1. Create a never-submitted Draft Thread -> `lcr agent show` must fail with "not found".
		// 2. Submit it, then mark the Review completed in SQLite -> `lcr agent show` must fail
		//    with the Completed Review message (410).
		const fixture = await startServerFixture();

		await assertRepoUntouched(fixture.repo, async () => {
			const draftThread = await uiRequest<ThreadDto>(
				fixture,
				"POST",
				"/ui/threads",
				makeLineThreadInput(fixture.baseSha, "Unsubmitted draft"),
			);

			const showDraft = await runCliProcess(
				cliPath,
				["agent", "show", String(draftThread.id)],
				{ cwd: fixture.repo.dir, env: fixture.env },
			);
			expect(showDraft.exitCode).not.toBe(0);
			expect(showDraft.stderr.toLowerCase()).toContain("not found");

			// Submit the Thread, then mark its Review completed directly in lcr.db (Complete Review
			// HTTP route arrives in M12).
			await uiRequest(fixture, "POST", "/ui/submit");
			const workspace = await resolveWorkspace(fixture.repo.dir, fixture.env);
			const dataDir = workspaceDataDir(workspace, fixture.env);
			const store = await openStore(dataDir);
			try {
				const active = store.getActiveReview();
				expect(active).not.toBeNull();
				store.transaction((tx) => {
					tx.completeReview((active as { id: string }).id, Date.now());
				});
			} finally {
				store.close();
			}

			const showCompleted = await runCliProcess(
				cliPath,
				["agent", "show", String(draftThread.id)],
				{ cwd: fixture.repo.dir, env: fixture.env },
			);
			expect(showCompleted.exitCode).not.toBe(0);
			expect(showCompleted.stderr).toContain("Completed Review");
		});
	});

	it('fails fast with `run "lcr server start" in this Workspace` when no server is running (W6)', async () => {
		// Setup: a real git repo with no server running.
		// Expect: `lcr agent pending` exits non-zero within 2 s, prints the start hint, and does not start a server.
		const repo = await makeRepo({
			commits: [{ message: "init", files: { "a.txt": "hello\n" } }],
		});
		cleanups.push(() => repo.cleanup());
		const dataHome = await mkdtemp(path.join(tmpdir(), "lcr-nosrv-xdg-"));
		cleanups.push(() => rm(dataHome, { recursive: true, force: true }));
		const env: NodeJS.ProcessEnv = { ...process.env, XDG_DATA_HOME: dataHome };

		const startedAt = Date.now();
		const run = await runCliProcess(cliPath, ["agent", "pending"], {
			cwd: repo.dir,
			env,
		});
		const elapsedMs = Date.now() - startedAt;

		expect(run.exitCode).not.toBe(0);
		expect(elapsedMs).toBeLessThan(2_000);
		expect(run.stderr).toContain('run "lcr server start" in this Workspace');
	});

	it("fails with the not-a-repo message when run outside a git repository (W7)", async () => {
		// Setup: a plain temporary directory that is not inside any git repository.
		// Expect: `lcr agent pending` exits non-zero with a clear not-a-repo error.
		const nonRepoDir = await mkdtemp(path.join(tmpdir(), "lcr-nonrepo-"));
		cleanups.push(() => rm(nonRepoDir, { recursive: true, force: true }));
		const dataHome = await mkdtemp(path.join(tmpdir(), "lcr-nonrepo-xdg-"));
		cleanups.push(() => rm(dataHome, { recursive: true, force: true }));
		const env: NodeJS.ProcessEnv = { ...process.env, XDG_DATA_HOME: dataHome };

		const run = await runCliProcess(cliPath, ["agent", "pending"], {
			cwd: nonRepoDir,
			env,
		});
		expect(run.exitCode).not.toBe(0);
		expect(run.stderr.toLowerCase()).toContain("git repository");
	});

	it("encourages a closing Comment in `lcr agent resolve --help` (ST2)", async () => {
		// Setup: run `lcr agent resolve --help` via the built CLI.
		// Expect: exits 0 and mentions including a closing Comment with `-m`.
		const run = await runCliProcess(cliPath, ["agent", "resolve", "--help"], {
			cwd: process.cwd(),
			env: process.env,
		});
		expect(run.exitCode).toBe(0);
		expect(run.stdout.toLowerCase()).toContain("closing comment");
		expect(run.stdout).toContain("-m");
	});
});
