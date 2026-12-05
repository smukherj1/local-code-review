import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serveUi } from "./static.js";

describe("serveUi with embedded assets [unit]", () => {
	let backingDir: string;
	let app: Hono;

	beforeAll(async () => {
		// Setup: write backing files into a temp directory and map logical POSIX UI paths to them.
		backingDir = await mkdtemp(path.join(tmpdir(), "lcr-embedded-ui-"));
		const indexPath = path.join(backingDir, "index-entry.html");
		const jsPath = path.join(backingDir, "bundle.js");
		const cssPath = path.join(backingDir, "styles.css");
		await writeFile(indexPath, "<!doctype html><html><body>lcr</body></html>");
		await writeFile(jsPath, "console.log('ok');");
		await writeFile(cssPath, "body { margin: 0; }");

		const assets = new Map<string, string>([
			["index.html", indexPath],
			["assets/app.js", jsPath],
			["assets/style.css", cssPath],
		]);

		app = new Hono();
		app.use("*", serveUi({ kind: "embedded", assets }));
		app.notFound((c) => c.text("not found", 404));
	});

	afterAll(async () => {
		await rm(backingDir, { recursive: true, force: true });
	});

	it("serves index.html at / and falls back to index.html for extensionless client routes", async () => {
		// Setup: embedded asset map with index.html; request root and a nested client route.
		// Expect: both succeed with 200, text/html content type, no-cache header, and HTML body.
		for (const urlPath of ["/", "/some/client/route"]) {
			const res = await app.request(urlPath);
			expect(res.status).toBe(200);
			expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
			expect(res.headers.get("cache-control")).toBe("no-cache");
			expect(await res.text()).toContain("<body>lcr</body>");
		}
	});

	it("serves nested assets with matching Content-Type and supports HEAD", async () => {
		// Setup: embedded asset map containing assets/app.js and assets/style.css.
		// Expect: GET returns 200 with JS/CSS content types and bodies; HEAD returns 200 with headers.
		const jsRes = await app.request("/assets/app.js");
		expect(jsRes.status).toBe(200);
		expect(jsRes.headers.get("content-type")).toBe(
			"text/javascript; charset=utf-8",
		);
		expect(jsRes.headers.get("cache-control")).toBe("no-cache");
		expect(await jsRes.text()).toBe("console.log('ok');");

		const cssRes = await app.request("/assets/style.css");
		expect(cssRes.status).toBe(200);
		expect(cssRes.headers.get("content-type")).toBe("text/css; charset=utf-8");
		expect(await cssRes.text()).toBe("body { margin: 0; }");

		const headRes = await app.request("/assets/app.js", { method: "HEAD" });
		expect(headRes.status).toBe(200);
		expect(headRes.headers.get("content-type")).toBe(
			"text/javascript; charset=utf-8",
		);
	});

	it("passes through (404) for missing extensioned files, traversal attempts, malformed encoding, and non-GET/HEAD", async () => {
		// Setup: embedded asset map mounted before a 404 fallback.
		// Expect: missing files with extensions, traversal paths, malformed percent-encoding, and POST all return 404.
		for (const urlPath of [
			"/assets/missing.js",
			"/..%2fsecret",
			"/%2e%2e/secret.txt",
			"/assets/..%2findex.html",
			"/%E0%A4%A",
		]) {
			const res = await app.request(urlPath);
			expect(res.status, `expected 404 for ${urlPath}`).toBe(404);
		}

		const postRes = await app.request("/", { method: "POST" });
		expect(postRes.status).toBe(404);
	});
});
