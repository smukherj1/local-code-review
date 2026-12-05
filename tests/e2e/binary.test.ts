import { chmod, copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCliProcess, startServerProcess } from "../helpers/cli-process.js";
import { makeRepo, type RepoHandle } from "../helpers/git-repo.js";

/** Root of the repository where `npm run build` produces `dist/lcr`. */
const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

/** Path of the compiled standalone `lcr` binary produced by `npm run build`. */
const BUILT_BINARY = path.join(REPO_ROOT, "dist", "lcr");

describe("standalone compiled binary [e2e]", () => {
	let binDir: string;
	let isolatedBin: string;
	let repo: RepoHandle;
	let xdg: string;

	beforeAll(async () => {
		// Setup: copy only the standalone `lcr` executable into an isolated temp dir with no `ui/` sibling.
		binDir = await mkdtemp(path.join(tmpdir(), "lcr-bin-e2e-"));
		isolatedBin = path.join(binDir, "lcr");
		await copyFile(BUILT_BINARY, isolatedBin);
		await chmod(isolatedBin, 0o755);

		repo = await makeRepo({
			commits: [{ message: "init", files: { "a.txt": "a\n" } }],
		});
		xdg = await mkdtemp(path.join(tmpdir(), "lcr-bin-xdg-"));
	});

	afterAll(async () => {
		await repo?.cleanup();
		if (binDir !== undefined) {
			await rm(binDir, { recursive: true, force: true });
		}
		if (xdg !== undefined) {
			await rm(xdg, { recursive: true, force: true });
		}
	});

	it("serves the embedded UI and hashed assets from an isolated directory without dist/ui on disk", async () => {
		// Setup: start the isolated standalone binary in a temp git repo with a fresh XDG_DATA_HOME.
		// Expect: handshake sets cookie; `/` returns HTML with Vite script/stylesheet tags; hashed JS
		// and CSS assets return 200 with matching Content-Type and non-empty body; `/some/client/route`
		// falls back to index.html; `server stop` exits 0 for both CLI and server process.
		const env = { ...process.env, XDG_DATA_HOME: xdg };
		const server = await startServerProcess(isolatedBin, {
			cwd: repo.dir,
			env,
		});

		try {
			expect(server.alreadyRunning).toBe(false);

			const handshake = await fetch(server.url, { redirect: "manual" });
			expect(handshake.status).toBe(303);
			const cookie = (handshake.headers.get("set-cookie") ?? "").split(";")[0];
			expect(cookie).toBeTruthy();

			const baseUrl = `http://127.0.0.1:${server.port}`;
			const headers = { cookie: cookie ?? "" };

			const pageRes = await fetch(`${baseUrl}/`, { headers });
			expect(pageRes.status).toBe(200);
			expect(pageRes.headers.get("content-type")).toContain("text/html");
			const html = await pageRes.text();
			expect(html).toContain("<html");

			const jsMatch = html.match(/src="(\/assets\/[^"]+\.js)"/);
			const cssMatch = html.match(/href="(\/assets\/[^"]+\.css)"/);
			expect(jsMatch?.[1]).toBeTruthy();
			expect(cssMatch?.[1]).toBeTruthy();

			const jsRes = await fetch(`${baseUrl}${jsMatch?.[1]}`, { headers });
			expect(jsRes.status).toBe(200);
			expect(jsRes.headers.get("content-type")).toContain("text/javascript");
			expect((await jsRes.text()).length).toBeGreaterThan(0);

			const cssRes = await fetch(`${baseUrl}${cssMatch?.[1]}`, { headers });
			expect(cssRes.status).toBe(200);
			expect(cssRes.headers.get("content-type")).toContain("text/css");
			expect((await cssRes.text()).length).toBeGreaterThan(0);

			const spaRes = await fetch(`${baseUrl}/some/client/route`, { headers });
			expect(spaRes.status).toBe(200);
			expect(spaRes.headers.get("content-type")).toContain("text/html");
			expect(await spaRes.text()).toContain("<html");
		} finally {
			const stop = await runCliProcess(isolatedBin, ["server", "stop"], {
				cwd: repo.dir,
				env,
			});
			expect(stop.exitCode).toBe(0);
			expect(await server.exited).toBe(0);
		}
	});
});
