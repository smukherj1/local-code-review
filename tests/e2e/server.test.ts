import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCliProcess, startServerProcess } from "../helpers/cli-process.js";
import { makeRepo, type RepoHandle } from "../helpers/git-repo.js";
import { type InstalledPackage, installPackedLcr } from "../helpers/package.js";

describe("server start and stop from the tarball [e2e]", () => {
	let installed: InstalledPackage;
	let repo: RepoHandle;
	let xdg: string;

	beforeAll(async () => {
		installed = await installPackedLcr();
		repo = await makeRepo({
			commits: [{ message: "init", files: { "a.txt": "a\n" } }],
		});
		xdg = await mkdtemp(path.join(tmpdir(), "lcr-e2e-xdg-"));
	});

	afterAll(async () => {
		await installed?.cleanup();
		await repo?.cleanup();
		if (xdg !== undefined) {
			await rm(xdg, { recursive: true, force: true });
		}
	});

	it("starts the server, serves the UI through the handshake, and stops it", async () => {
		// Setup: the `lcr` binary installed from the packed tarball, a temp repo and data root.
		// Expect: `lcr server start --no-open-browser` prints a tokenised URL; the handshake sets
		// the cookie and the UI's index.html is served; `lcr server stop` exits 0, the server
		// process exits 0 and server.json is deleted.
		const env = { ...process.env, XDG_DATA_HOME: xdg };
		const server = await startServerProcess(installed.binPath, {
			cwd: repo.dir,
			env,
		});
		expect(server.alreadyRunning).toBe(false);

		const handshake = await fetch(server.url, { redirect: "manual" });
		expect(handshake.status).toBe(303);
		const cookie = (handshake.headers.get("set-cookie") ?? "").split(";")[0];
		const page = await fetch(`http://127.0.0.1:${server.port}/`, {
			headers: { cookie: cookie ?? "" },
		});
		expect(page.status).toBe(200);
		expect(await page.text()).toContain("<html");

		const stop = await runCliProcess(installed.binPath, ["server", "stop"], {
			cwd: repo.dir,
			env,
		});
		expect(stop.exitCode).toBe(0);
		expect(await server.exited).toBe(0);
		const dataRoot = path.join(xdg, "lcr", "workspaces");
		const [hash] = await readdir(dataRoot);
		await expect(
			stat(path.join(dataRoot, hash ?? "", "server.json")),
		).rejects.toThrow();
	});
});
