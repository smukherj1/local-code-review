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

	it("shows the Reload banner on disk edit and relocates moved Threads after clicking Reload", async () => {
		// Setup: a separate temp repo with a modified file and a running server from the packed tarball.
		// Action:
		//   1. Open tokenised URL, create and submit a Line Thread on work line 2.
		//   2. Edit the file on disk by inserting 2 lines above line 2.
		//   3. Wait for the Reload banner to appear, then click Reload inside the banner.
		// Expect: the banner appears promptly (~1 s), disappears after Reload, the newly inserted
		//   line is rendered in the diff, and Thread #1 is shown at its relocated position (Line 4).
		const watchRepo = await makeRepo({
			commits: [
				{
					message: "initial commit",
					files: {
						"src/calc.ts":
							"export function add(a: number, b: number) {\n  return a + b;\n}\n",
					},
				},
			],
		});
		const watchXdg = await mkdtemp(path.join(tmpdir(), "lcr-e2e-watch-xdg-"));
		const env = { ...process.env, XDG_DATA_HOME: watchXdg };
		let watchServer: ServerProcess | undefined;

		try {
			await writeFile(
				path.join(watchRepo.dir, "src/calc.ts"),
				"export function add(a: number, b: number) {\n  const total = a + b;\n  return total;\n}\n",
			);

			watchServer = await startServerProcess(installed.binPath, {
				cwd: watchRepo.dir,
				env,
			});

			const context = await browser.newContext();
			const page = await context.newPage();

			try {
				await page.goto(watchServer.url);
				await page.waitForSelector('[data-testid="new-line-no"]');
				expect(await page.getByTestId("reload-banner").count()).toBe(0);

				// 1. Create and submit a Line Thread on work line 2 (`const total = a + b;`).
				await page
					.getByRole("button", { name: "Comment on work line 2" })
					.click();
				await page.getByLabel("Comment body").fill("Check overflow here.");
				await page.getByRole("button", { name: "Add Draft" }).click();
				await page.getByText("Check overflow here.").waitFor();
				await page.getByRole("button", { name: "Submit" }).click();
				await expect
					.poll(() => page.getByTestId("draft-count").textContent())
					.toBe("0 drafts");

				const threadCard = page.getByTestId("thread-card-1");
				expect(await threadCard.textContent()).toContain("work L2");

				// 2. Edit the file on disk, shifting line 2 down to line 4.
				await writeFile(
					path.join(watchRepo.dir, "src/calc.ts"),
					[
						"export function add(a: number, b: number) {",
						"  // added after open",
						"  // second inserted line",
						"  const total = a + b;",
						"  return total;",
						"}",
						"",
					].join("\n"),
				);

				// 3. Reload banner appears within ~1 s (allow 2 s ceiling for CI jitter).
				const banner = page.getByTestId("reload-banner");
				await banner.waitFor({ timeout: 2_000 });
				expect(await banner.textContent()).toContain("Files changed on disk.");

				// 4. Clicking Reload hides the banner, shows the new line, and moves Thread #1 to Line 4.
				await banner.getByRole("button", { name: "Reload" }).click();
				await expect
					.poll(() => page.getByTestId("reload-banner").count())
					.toBe(0);
				await page.getByText("// added after open").waitFor({ timeout: 5_000 });
				await expect
					.poll(() => page.getByTestId("thread-card-1").textContent(), {
						timeout: 5_000,
					})
					.toContain("work L4");
			} finally {
				await context.close();
			}
		} finally {
			if (watchServer !== undefined) {
				await runCliProcess(installed.binPath, ["server", "stop"], {
					cwd: watchRepo.dir,
					env,
				}).catch(() => undefined);
				await watchServer.exited.catch(() => undefined);
			}
			await watchRepo.cleanup();
			await rm(watchXdg, { recursive: true, force: true });
		}
	});
});
