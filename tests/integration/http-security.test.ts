import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/server/http/index.js";

const TOKEN = "test-token-0123456789";
const PORT = 41234;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://${HOST}`;
const COOKIE = `lcr_${PORT}=${TOKEN}`;
const CSP = "default-src 'self'; connect-src 'self'";

let uiDir: string;
let secretPath: string;
let app: Hono;
let shutdownCalls = 0;

beforeAll(async () => {
	// A minimal built UI: one HTML entry page and one script asset.
	uiDir = await mkdtemp(path.join(tmpdir(), "lcr-ui-"));
	await writeFile(path.join(uiDir, "index.html"), "<!doctype html><p>lcr</p>");
	await writeFile(path.join(uiDir, "app.js"), "console.log(1);");
	// A file next to the UI directory that must never be served.
	secretPath = `${uiDir}-secret.txt`;
	await writeFile(secretPath, "SECRET");
	app = createApp({
		token: TOKEN,
		port: PORT,
		ui: { kind: "dir", dir: uiDir },
		log: () => undefined,
		services: {
			health: () => ({ workspace: "/ws", version: "1.2.3", pid: 42 }),
			shutdown: async () => {
				shutdownCalls += 1;
			},
		},
	});
});

afterAll(async () => {
	await rm(uiDir, { recursive: true, force: true });
	await rm(secretPath, { force: true });
});

/** Sends a request to the in-process app with `headers` (no defaults are added). */
function send(
	urlPath: string,
	init: { method?: string; headers?: Record<string, string> } = {},
): Promise<Response> {
	return Promise.resolve(
		app.request(`http://${HOST}${urlPath}`, {
			method: init.method ?? "GET",
			headers: init.headers ?? {},
		}),
	);
}

/** Collects every response header name that starts with `access-control-`. */
function corsHeaders(response: Response): string[] {
	return [...response.headers.keys()].filter((name) =>
		name.toLowerCase().startsWith("access-control-"),
	);
}

describe("http security [integration]", () => {
	it("rejects a wrong or missing Host with 403, even with a valid token", async () => {
		// Setup: valid bearer token on `health`, but a DNS-rebinding style Host.
		// Expect: 403 `forbidden` for a foreign Host, a wrong port and a missing Host.
		for (const host of ["evil.example:41234", "127.0.0.1:1", undefined]) {
			const headers: Record<string, string> = {
				authorization: `Bearer ${TOKEN}`,
			};
			if (host !== undefined) {
				headers.host = host;
			}
			const response = await send("/api/v1/health", { headers });
			expect(response.status).toBe(403);
			expect(await response.json()).toEqual({
				error: { code: "forbidden", message: expect.any(String) },
			});
		}
	});

	it("accepts both 127.0.0.1 and localhost as Host", async () => {
		// Setup: valid bearer token with each allowed Host form.
		// Expect: `health` answers 200 with the services' data.
		for (const host of [HOST, `localhost:${PORT}`]) {
			const response = await send("/api/v1/health", {
				headers: { host, authorization: `Bearer ${TOKEN}` },
			});
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({
				workspace: "/ws",
				version: "1.2.3",
				pid: 42,
			});
		}
	});

	it("rejects a ui/* POST with a foreign Origin or no Origin with 403", async () => {
		// Setup: valid cookie; the Origin is foreign, then absent.
		// Expect: 403 `forbidden` both times (CSRF protection, SEC3).
		for (const origin of ["http://evil.example", undefined]) {
			const headers: Record<string, string> = { host: HOST, cookie: COOKIE };
			if (origin !== undefined) {
				headers.origin = origin;
			}
			const response = await send("/api/v1/ui/threads", {
				method: "POST",
				headers,
			});
			expect(response.status).toBe(403);
		}
	});

	it("lets a ui/* request with the right cookie and Origin past the security checks", async () => {
		// Setup: valid cookie and same-origin Origin on a route that does not exist yet.
		// Expect: 404 `not-found` (the request passed auth), not 401/403.
		const response = await send("/api/v1/ui/threads", {
			method: "POST",
			headers: { host: HOST, cookie: COOKIE, origin: ORIGIN },
		});
		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({
			error: { code: "not-found" },
		});
	});

	it("rejects agent/* and control/* requests that carry any Origin with 403", async () => {
		// Setup: valid bearer token plus a same-origin Origin header.
		// Expect: 403, because bearer routes are never called from a browser; shutdown is not run.
		for (const [method, urlPath] of [
			["GET", "/api/v1/agent/pending"],
			["POST", "/api/v1/control/shutdown"],
			["GET", "/api/v1/health"],
		] as const) {
			const response = await send(urlPath, {
				method,
				headers: {
					host: HOST,
					origin: ORIGIN,
					authorization: `Bearer ${TOKEN}`,
				},
			});
			expect(response.status).toBe(403);
		}
		expect(shutdownCalls).toBe(0);
	});

	it("rejects a missing or wrong cookie or bearer token with 401", async () => {
		// Setup: ui/* with no cookie and a wrong cookie; bearer routes with no token,
		// a wrong token, and the right token in a non-bearer scheme.
		// Expect: 401 `unauthorized` for every case.
		const cases: Array<[string, Record<string, string>]> = [
			["/api/v1/ui/state", {}],
			["/api/v1/ui/state", { cookie: `lcr_${PORT}=wrong` }],
			["/api/v1/ui/state", { cookie: `lcr_1=${TOKEN}` }],
			["/api/v1/agent/pending", {}],
			["/api/v1/agent/pending", { authorization: "Bearer wrong" }],
			["/api/v1/health", { authorization: `Basic ${TOKEN}` }],
		];
		for (const [urlPath, headers] of cases) {
			const response = await send(urlPath, {
				headers: { host: HOST, ...headers },
			});
			expect(response.status).toBe(401);
			expect(await response.json()).toMatchObject({
				error: { code: "unauthorized" },
			});
		}
	});

	it("runs shutdown on an authenticated POST control/shutdown", async () => {
		// Setup: valid bearer token and no Origin.
		// Expect: 200 and the shutdown service called exactly once.
		const before = shutdownCalls;
		const response = await send("/api/v1/control/shutdown", {
			method: "POST",
			headers: { host: HOST, authorization: `Bearer ${TOKEN}` },
		});
		expect(response.status).toBe(200);
		expect(shutdownCalls).toBe(before + 1);
	});

	it("never sends Access-Control-* headers", async () => {
		// Setup: a CORS preflight, an authenticated request, a rejected one and a static file.
		// Expect: no response carries any Access-Control-* header (no CORS, SEC3).
		const responses = await Promise.all([
			send("/api/v1/ui/state", {
				method: "OPTIONS",
				headers: {
					host: HOST,
					origin: "http://evil.example",
					"access-control-request-method": "POST",
				},
			}),
			send("/api/v1/health", {
				headers: { host: HOST, authorization: `Bearer ${TOKEN}` },
			}),
			send("/api/v1/ui/state", { headers: { host: "evil.example" } }),
			send("/", { headers: { host: HOST } }),
		]);
		for (const response of responses) {
			expect(corsHeaders(response)).toEqual([]);
		}
	});
});

describe("browser handshake [integration]", () => {
	it("swaps a good URL token for an HttpOnly SameSite=Strict cookie and redirects to /", async () => {
		// Setup: GET /?t=<good token>.
		// Expect: 303 to `/` with `lcr_<port>` set to the token, flagged HttpOnly and SameSite=Strict.
		const response = await send(`/?t=${TOKEN}`, { headers: { host: HOST } });
		expect(response.status).toBe(303);
		expect(response.headers.get("location")).toBe("/");
		const cookie = response.headers.get("set-cookie") ?? "";
		expect(cookie).toContain(`lcr_${PORT}=${TOKEN}`);
		expect(cookie).toContain("HttpOnly");
		expect(cookie).toContain("SameSite=Strict");
		expect(cookie).toContain("Path=/");
	});

	it("rejects a bad URL token with 401 and sets no cookie", async () => {
		// Setup: GET /?t=<bad token>.
		// Expect: 401 and no Set-Cookie header.
		const response = await send("/?t=bad", { headers: { host: HOST } });
		expect(response.status).toBe(401);
		expect(response.headers.get("set-cookie")).toBeNull();
	});
});

describe("static UI [integration]", () => {
	it("serves the UI with the strict CSP header", async () => {
		// Setup: the temp UI directory holds index.html and app.js.
		// Expect: `/`, `/app.js` and a client-side route all answer 200 with the strict CSP.
		for (const [urlPath, type] of [
			["/", "text/html"],
			["/app.js", "text/javascript"],
			["/threads/12", "text/html"],
		] as const) {
			const response = await send(urlPath, { headers: { host: HOST } });
			expect(response.status).toBe(200);
			expect(response.headers.get("content-type")).toContain(type);
			expect(response.headers.get("content-security-policy")).toBe(CSP);
		}
	});

	it("does not serve files outside the UI directory or fall back for API paths", async () => {
		// Setup: a secret file next to the UI directory, reached through `..` written with
		// an encoded dot and with an encoded slash; a missing asset; an unknown API path.
		// Expect: 404 for each, the secret is never returned, and the SPA fallback never
		// answers under /api/v1.
		const secretName = path.basename(secretPath);
		for (const urlPath of [
			`/%2e%2e/${secretName}`,
			`/..%2f${secretName}`,
			"/missing.js",
			"/api/v1/unknown",
		]) {
			const response = await send(urlPath, { headers: { host: HOST } });
			expect(response.status).toBe(404);
			expect(await response.text()).not.toContain("SECRET");
		}
	});
});
