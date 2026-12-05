import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	runCliProcess,
	type ServerProcess,
	startServerProcess,
} from "../helpers/cli-process.js";
import { makeRepo, type RepoHandle } from "../helpers/git-repo.js";
import { type InstalledPackage, installPackedLcr } from "../helpers/package.js";

describe("end-to-end review flow with Playwright [e2e]", () => {
	let installed: InstalledPackage;
	let repo: RepoHandle;
	let xdg: string;
	let browser: Browser;
	let server: ServerProcess | undefined;

	beforeAll(async () => {
		installed = await installPackedLcr();
		repo = await makeRepo({
			commits: [
				{
					message: "initial commit",
					files: {
						"src/hello.ts": "export function greet() {\n  return 'hi';\n}\n",
					},
				},
			],
		});
		await writeFile(
			path.join(repo.dir, "src/hello.ts"),
			'export function greet(name: string) {\n  return "hi " + name;\n}\n',
		);
		xdg = await mkdtemp(path.join(tmpdir(), "lcr-e2e-review-xdg-"));
		browser = await chromium.launch();
	});

	afterAll(async () => {
		if (browser !== undefined) {
			await browser.close();
		}
		if (server !== undefined) {
			const env = { ...process.env, XDG_DATA_HOME: xdg };
			await runCliProcess(installed.binPath, ["server", "stop"], {
				cwd: repo.dir,
				env,
			}).catch(() => undefined);
			await server.exited.catch(() => undefined);
		}
		await installed?.cleanup();
		await repo?.cleanup();
		if (xdg !== undefined) {
			await rm(xdg, { recursive: true, force: true });
		}
	});

	it("opens the tokenised URL, submits a Line Thread, receives an agent reply live, and updates the title count", async () => {
		// Setup: packed tarball binary running in a temp repo with a modified file.
		// Action:
		//   1. Open tokenised URL in Playwright.
		//   2. Click a diff line, add a Draft Comment, and click Submit.
		//   3. Run `lcr agent pending` and verify the submitted Thread is listed.
		//   4. Run `lcr agent comment` to post a reply.
		// Expect: the agent reply appears in the browser live without a page reload,
		// and document.title updates to "(1) lcr".
		const env = { ...process.env, XDG_DATA_HOME: xdg };
		server = await startServerProcess(installed.binPath, {
			cwd: repo.dir,
			env,
		});

		const context = await browser.newContext();
		const page = await context.newPage();

		try {
			// 1. Open tokenised URL; handshake redirects to "/" and sets cookie.
			await page.goto(server.url);
			await page.waitForSelector('[data-testid="new-line-no"]');
			expect(page.url()).not.toContain("?t=");
			expect(await page.title()).toBe("(0) lcr");

			// 2. Click line 2 on the working side, compose a Draft, and Submit.
			await page
				.getByRole("button", { name: "Comment on work line 2" })
				.click();
			await page
				.getByLabel("Comment body")
				.fill("Please guard against empty names.");
			await page.getByRole("button", { name: "Add Draft" }).click();

			await page.getByText("Please guard against empty names.").waitFor();
			await expect
				.poll(() => page.getByTestId("draft-count").textContent())
				.toBe("1 draft");

			await page.getByRole("button", { name: "Submit" }).click();
			await expect
				.poll(() => page.getByTestId("draft-count").textContent())
				.toBe("0 drafts");

			// 3. `lcr agent pending` lists the submitted Thread.
			const pending = await runCliProcess(
				installed.binPath,
				["agent", "pending"],
				{ cwd: repo.dir, env },
			);
			expect(pending.exitCode).toBe(0);
			expect(pending.stdout).toContain("#1");
			expect(pending.stdout).toContain("Please guard against empty names.");

			// 4. `lcr agent comment` posts a reply.
			const reply = await runCliProcess(
				installed.binPath,
				["agent", "comment", "1", "Added an empty-name guard."],
				{ cwd: repo.dir, env },
			);
			expect(reply.exitCode).toBe(0);

			// 5. Reply appears live in the browser without a reload, and title count becomes 1.
			await page
				.getByText("Added an empty-name guard.")
				.waitFor({ timeout: 5000 });
			await expect.poll(() => page.title(), { timeout: 5000 }).toBe("(1) lcr");
		} finally {
			await context.close();
		}
	});
});
