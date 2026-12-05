import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/server/http/index.js";
import {
	createGitVcs,
	resolveWorkspace,
} from "../../src/server/io/vcs/index.js";
import { startServer } from "../../src/server/main.js";
import {
	createEventBus,
	createReviewService,
} from "../../src/server/services/index.js";
import { openStore } from "../../src/server/storage/index.js";
import {
	ReviewerStateResponseSchema,
	SubmitResponseSchema,
	ThreadDtoSchema,
	type UiEvent,
} from "../../src/shared/index.js";
import { assertRepoUntouched, makeRepo } from "../helpers/git-repo.js";

const TOKEN = "reviewer-api-test-token";
const PORT = 43210;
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
 * Creates an in-process Hono app backed by a real SQLite Store and real git repository.
 */
async function setupAppFixture() {
	const repo = await makeRepo({
		commits: [
			{
				message: "initial",
				files: { "hello.ts": "const x = 1;\nexport { x };\n" },
			},
		],
		files: {
			"hello.ts": "const x = 2;\nexport { x };\n",
		},
	});
	cleanups.push(() => repo.cleanup());

	const dataDir = await mkdtemp(path.join(tmpdir(), "lcr-http-data-"));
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

	return { repo, app, review, bus };
}

/**
 * Sends an authenticated Reviewer request to the in-process Hono `app`.
 */
function uiRequest(
	app: Hono,
	urlPath: string,
	init: { method?: string; body?: unknown; rawBody?: string } = {},
): Promise<Response> {
	const method = init.method ?? "GET";
	const headers: Record<string, string> = {
		host: HOST,
		cookie: COOKIE,
	};
	if (method !== "GET" && method !== "HEAD") {
		headers.origin = ORIGIN;
	}
	let body: string | undefined;
	if (init.rawBody !== undefined) {
		headers["content-type"] = "application/json";
		body = init.rawBody;
	} else if (init.body !== undefined) {
		headers["content-type"] = "application/json";
		body = JSON.stringify(init.body);
	}
	return Promise.resolve(
		app.request(`http://${HOST}${urlPath}`, { method, headers, body }),
	);
}

/**
 * Exchanges the server's tokenised launch URL for a Cookie header value and origin.
 */
async function handshake(url: string): Promise<{
	readonly origin: string;
	readonly cookie: string;
}> {
	const parsed = new URL(url);
	const response = await fetch(url, { redirect: "manual" });
	expect(response.status).toBe(303);
	const setCookie = response.headers.get("set-cookie") ?? "";
	const cookie = setCookie.split(";")[0] ?? "";
	expect(cookie).toMatch(/^lcr_\d+=/);
	return { origin: parsed.origin, cookie };
}

/**
 * Reads SSE frames from a streaming `Response` until `predicate` is satisfied or `timeoutMs` elapses.
 */
async function readSseEvents(
	response: Response,
	predicate: (events: readonly UiEvent[]) => boolean,
	timeoutMs = 5_000,
): Promise<UiEvent[]> {
	const reader = response.body?.getReader();
	if (reader === undefined) {
		throw new Error("SSE response had no body reader.");
	}
	const decoder = new TextDecoder();
	const events: UiEvent[] = [];
	let buffer = "";

	const deadline = Date.now() + timeoutMs;
	while (!predicate(events)) {
		const remaining = deadline - Date.now();
		if (remaining <= 0) {
			throw new Error(
				`Timed out waiting for SSE events; received so far: ${JSON.stringify(events)}`,
			);
		}
		const chunk = await Promise.race([
			reader.read(),
			new Promise<never>((_, reject) =>
				setTimeout(() => reject(new Error("SSE read timed out.")), remaining),
			),
		]);
		if (chunk.done) {
			break;
		}
		buffer += decoder.decode(chunk.value, { stream: true });
		const frames = buffer.split("\n\n");
		buffer = frames.pop() ?? "";
		for (const frame of frames) {
			const dataLine = frame
				.split("\n")
				.find((line) => line.startsWith("data:"));
			if (dataLine === undefined) {
				continue;
			}
			events.push(JSON.parse(dataLine.slice("data:".length).trim()) as UiEvent);
		}
	}

	await reader.cancel();
	return events;
}

describe("Reviewer HTTP API [integration]", () => {
	it("serves diff, file, thread creation, draft editing, submission, and state", async () => {
		// Setup: real git repo with one modified file and an in-process Hono app.
		// Expect: diff returns the snapshot and file, file reads both sides, creating/editing/submitting
		// a Draft succeeds and validates against the shared Zod schemas.
		const { repo, app } = await setupAppFixture();

		await assertRepoUntouched(repo, async () => {
			const diffRes = await uiRequest(app, "/api/v1/ui/diff");
			expect(diffRes.status).toBe(200);
			const diff = (await diffRes.json()) as {
				base: string;
				snapshot: string;
				diff:
					| { kind: "ok"; files: Array<{ path: string }> }
					| { kind: "base-missing" };
				conflicts: string[];
				positions: Record<string, unknown>;
			};
			expect(diff.diff.kind).toBe("ok");
			expect(diff.conflicts).toEqual([]);
			if (diff.diff.kind !== "ok") {
				throw new Error("Expected ok diff.");
			}
			expect(diff.diff.files.map((f) => f.path)).toEqual(["hello.ts"]);

			const workFileRes = await uiRequest(
				app,
				`/api/v1/ui/file?snapshot=${encodeURIComponent(diff.snapshot)}&path=hello.ts&side=work`,
			);
			expect(workFileRes.status).toBe(200);
			expect(await workFileRes.json()).toEqual({
				kind: "text",
				text: "const x = 2;\nexport { x };\n",
			});

			const baseFileRes = await uiRequest(
				app,
				`/api/v1/ui/file?snapshot=${encodeURIComponent(diff.snapshot)}&path=hello.ts&side=base`,
			);
			expect(baseFileRes.status).toBe(200);
			expect(await baseFileRes.json()).toEqual({
				kind: "text",
				text: "const x = 1;\nexport { x };\n",
			});

			const createRes = await uiRequest(app, "/api/v1/ui/threads", {
				method: "POST",
				body: {
					kind: "line",
					base: diff.base,
					path: "hello.ts",
					side: "work",
					start: 1,
					end: 1,
					snapshot: ["const x = 2;"],
					contextBefore: [],
					contextAfter: ["export { x };"],
					body: "Initial draft",
				},
			});
			expect(createRes.status).toBe(201);
			const thread = ThreadDtoSchema.parse(await createRes.json());
			const commentId = thread.comments[0]?.id as string;

			const patchRes = await uiRequest(
				app,
				`/api/v1/ui/comments/${commentId}`,
				{
					method: "PATCH",
					body: { body: "Edited draft" },
				},
			);
			expect(patchRes.status).toBe(200);
			expect((await patchRes.json()).body).toBe("Edited draft");

			const submitRes = await uiRequest(app, "/api/v1/ui/submit", {
				method: "POST",
			});
			expect(submitRes.status).toBe(200);
			const submitted = SubmitResponseSchema.parse(await submitRes.json());
			expect(submitted.submitted).toBe(1);

			const stateRes = await uiRequest(app, "/api/v1/ui/state");
			expect(stateRes.status).toBe(200);
			const state = ReviewerStateResponseSchema.parse(await stateRes.json());
			expect(state.threads[0]?.comments[0]?.state).toBe("submitted");
		});
	});

	it("rejects PATCH or DELETE on a submitted Comment with 409 invalid-state", async () => {
		// Setup: create a Workspace Thread and Submit it so its Comment is `"submitted"`.
		// Expect: both PATCH and DELETE on that Comment return 409 `invalid-state`.
		const { repo, app } = await setupAppFixture();

		await assertRepoUntouched(repo, async () => {
			const createRes = await uiRequest(app, "/api/v1/ui/threads", {
				method: "POST",
				body: { kind: "workspace", body: "Ship it?" },
			});
			const thread = ThreadDtoSchema.parse(await createRes.json());
			const commentId = thread.comments[0]?.id as string;

			expect(
				(await uiRequest(app, "/api/v1/ui/submit", { method: "POST" })).status,
			).toBe(200);

			const patchRes = await uiRequest(
				app,
				`/api/v1/ui/comments/${commentId}`,
				{
					method: "PATCH",
					body: { body: "Too late" },
				},
			);
			expect(patchRes.status).toBe(409);
			expect(await patchRes.json()).toMatchObject({
				error: { code: "invalid-state" },
			});

			const deleteRes = await uiRequest(
				app,
				`/api/v1/ui/comments/${commentId}`,
				{ method: "DELETE" },
			);
			expect(deleteRes.status).toBe(409);
			expect(await deleteRes.json()).toMatchObject({
				error: { code: "invalid-state" },
			});
		});
	});

	it("returns 404 not-found for an unknown Thread id", async () => {
		// Setup: no Thread #999 exists.
		// Expect: POST /api/v1/ui/threads/999/comments returns 404 `not-found`.
		const { app } = await setupAppFixture();

		const response = await uiRequest(app, "/api/v1/ui/threads/999/comments", {
			method: "POST",
			body: { body: "Reply to nowhere" },
		});
		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({
			error: { code: "not-found" },
		});
	});

	it("returns 400 invalid-request with Zod issues for malformed bodies", async () => {
		// Setup: send a Thread payload with invalid fields (`end < start` and empty body)
		// and a syntactically broken JSON body.
		// Expect: 400 `invalid-request` carrying the Zod `issues` array for schema failures.
		const { app } = await setupAppFixture();

		const invalidSchemaRes = await uiRequest(app, "/api/v1/ui/threads", {
			method: "POST",
			body: {
				kind: "line",
				base: "abc",
				path: "hello.ts",
				side: "work",
				start: 5,
				end: 2,
				snapshot: [],
				contextBefore: [],
				contextAfter: [],
				body: "",
			},
		});
		expect(invalidSchemaRes.status).toBe(400);
		const invalidPayload = (await invalidSchemaRes.json()) as {
			error: { code: string; issues?: unknown[] };
		};
		expect(invalidPayload.error.code).toBe("invalid-request");
		expect(Array.isArray(invalidPayload.error.issues)).toBe(true);
		expect((invalidPayload.error.issues ?? []).length).toBeGreaterThan(0);

		const badJsonRes = await uiRequest(app, "/api/v1/ui/threads", {
			method: "POST",
			rawBody: "{not valid json",
		});
		expect(badJsonRes.status).toBe(400);
		expect(await badJsonRes.json()).toMatchObject({
			error: { code: "invalid-request" },
		});
	});
});

describe("Reviewer SSE and restart durability [integration]", () => {
	it("streams thread-changed and drafts-changed over a real socket after commit", async () => {
		// Setup: start a real server over TCP, perform the browser cookie handshake, and subscribe
		// to `GET /api/v1/ui/events`. Then create a Draft Thread via HTTP POST.
		// Expect: SSE stream delivers `review-changed`, `thread-changed`, and `drafts-changed`,
		// and `GET /api/v1/ui/state` immediately reflects the committed Draft.
		const repo = await makeRepo({
			commits: [{ message: "init", files: { "a.txt": "hello\n" } }],
			files: { "a.txt": "hello world\n" },
		});
		cleanups.push(() => repo.cleanup());

		const xdgDataHome = await mkdtemp(path.join(tmpdir(), "lcr-sse-xdg-"));
		cleanups.push(() => rm(xdgDataHome, { recursive: true, force: true }));

		const started = await startServer({
			cwd: repo.dir,
			openBrowser: false,
			log: { write: () => undefined },
			env: { ...process.env, XDG_DATA_HOME: xdgDataHome },
		});
		if (started.alreadyRunning) {
			throw new Error("Expected a freshly started server.");
		}
		cleanups.push(async () => {
			await started.stop();
			await started.closed;
		});

		const { origin, cookie } = await handshake(started.url);

		const sseController = new AbortController();
		cleanups.push(async () => sseController.abort());
		const sseResponse = await fetch(`${origin}/api/v1/ui/events`, {
			headers: { cookie },
			signal: sseController.signal,
		});
		expect(sseResponse.status).toBe(200);
		expect(sseResponse.headers.get("content-type")).toContain(
			"text/event-stream",
		);

		const eventsPromise = readSseEvents(
			sseResponse,
			(received) =>
				received.some((e) => e.type === "thread-changed") &&
				received.some((e) => e.type === "drafts-changed"),
		);

		const createRes = await fetch(`${origin}/api/v1/ui/threads`, {
			method: "POST",
			headers: {
				cookie,
				origin,
				"content-type": "application/json",
			},
			body: JSON.stringify({ kind: "workspace", body: "Live draft" }),
		});
		expect(createRes.status).toBe(201);
		const created = ThreadDtoSchema.parse(await createRes.json());

		const events = await eventsPromise;
		expect(events).toContainEqual({ type: "review-changed" });
		expect(events).toContainEqual({ type: "thread-changed", id: created.id });
		expect(events).toContainEqual({ type: "drafts-changed" });

		// Verify the Draft is already committed and visible when querying state after the event.
		const stateRes = await fetch(`${origin}/api/v1/ui/state`, {
			headers: { cookie },
		});
		expect(stateRes.status).toBe(200);
		const state = ReviewerStateResponseSchema.parse(await stateRes.json());
		expect(state.threads).toHaveLength(1);
		expect(state.threads[0]?.comments[0]?.body).toBe("Live draft");
	});

	it("preserves Drafts across server stop and restart (S2)", async () => {
		// Setup: start server 1, create two Draft Comments, stop server 1, then start server 2
		// against the same repo and XDG_DATA_HOME.
		// Expect: `GET /api/v1/ui/state` on server 2 returns the exact same Review and Drafts.
		const repo = await makeRepo({
			commits: [{ message: "init", files: { "a.txt": "one\n" } }],
			files: { "a.txt": "two\n" },
		});
		cleanups.push(() => repo.cleanup());

		const xdgDataHome = await mkdtemp(path.join(tmpdir(), "lcr-restart-xdg-"));
		cleanups.push(() => rm(xdgDataHome, { recursive: true, force: true }));
		const env = { ...process.env, XDG_DATA_HOME: xdgDataHome };

		const first = await startServer({
			cwd: repo.dir,
			openBrowser: false,
			log: { write: () => undefined },
			env,
		});
		if (first.alreadyRunning) {
			throw new Error("Expected first server to start fresh.");
		}

		const firstAuth = await handshake(first.url);
		const createRes = await fetch(`${firstAuth.origin}/api/v1/ui/threads`, {
			method: "POST",
			headers: {
				cookie: firstAuth.cookie,
				origin: firstAuth.origin,
				"content-type": "application/json",
			},
			body: JSON.stringify({ kind: "workspace", body: "Persisted draft 1" }),
		});
		expect(createRes.status).toBe(201);
		const createdThread = ThreadDtoSchema.parse(await createRes.json());

		const replyRes = await fetch(
			`${firstAuth.origin}/api/v1/ui/threads/${createdThread.id}/comments`,
			{
				method: "POST",
				headers: {
					cookie: firstAuth.cookie,
					origin: firstAuth.origin,
					"content-type": "application/json",
				},
				body: JSON.stringify({ body: "Persisted draft 2" }),
			},
		);
		expect(replyRes.status).toBe(201);

		await first.stop();
		await first.closed;

		const second = await startServer({
			cwd: repo.dir,
			openBrowser: false,
			log: { write: () => undefined },
			env,
		});
		if (second.alreadyRunning) {
			throw new Error("Expected second server to start fresh after stop.");
		}
		cleanups.push(async () => {
			await second.stop();
			await second.closed;
		});

		const secondAuth = await handshake(second.url);
		const stateRes = await fetch(`${secondAuth.origin}/api/v1/ui/state`, {
			headers: { cookie: secondAuth.cookie },
		});
		expect(stateRes.status).toBe(200);
		const state = ReviewerStateResponseSchema.parse(await stateRes.json());
		expect(state.review?.id).toBe(createdThread.reviewId);
		expect(state.threads).toHaveLength(1);
		expect(state.threads[0]?.comments.map((c) => c.body)).toEqual([
			"Persisted draft 1",
			"Persisted draft 2",
		]);
		expect(state.threads[0]?.comments.every((c) => c.state === "draft")).toBe(
			true,
		);
	});
});
