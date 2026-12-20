import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { makeRepo } from "../../tests/helpers/git-repo.js";
import { addComment, readComments, resolveWorkspace } from "../store/index.js";
import { runCli } from "./index.js";

const tempDirsToClean: string[] = [];

afterEach(async () => {
	while (tempDirsToClean.length > 0) {
		const dir = tempDirsToClean.pop();
		if (dir !== undefined) {
			await rm(dir, { recursive: true, force: true });
		}
	}
});

/**
 * Runs `lcr` with captured stdout and stderr buffers.
 */
async function invokeCli(cwd: string, args: readonly string[]) {
	let stdout = "";
	let stderr = "";
	const exitCode = await runCli(["node", "lcr", ...args], {
		cwd,
		stdout: {
			write(chunk: string) {
				stdout += chunk;
			},
		},
		stderr: {
			write(chunk: string) {
				stderr += chunk;
			},
		},
	});
	return { exitCode, stdout, stderr };
}

/**
 * Creates a tracked temporary repository with an initial commit.
 */
async function createTrackedRepo() {
	const repo = await makeRepo({
		commits: [{ message: "init", files: { "src/auth.ts": "a\nb\nc\n" } }],
	});
	tempDirsToClean.push(repo.dir);
	return repo;
}

describe("lcr CLI", () => {
	it("prints help and exits 0 when invoked with no arguments", async () => {
		// Setup: fresh repo.
		const repo = await createTrackedRepo();

		// Call bare `lcr`; expect usage text and exit code 0.
		const result = await invokeCli(repo.dir, []);
		expect(result.exitCode).toBe(0);
		expect(result.stdout).toContain("Usage: lcr");
		expect(result.stderr).toBe("");
	});

	it("prints empty-list message in plain text and [] in JSON mode", async () => {
		// Setup: fresh repo with no comments stored.
		const repo = await createTrackedRepo();

		// Verify plain-text empty output (C3).
		const textResult = await invokeCli(repo.dir, ["list"]);
		expect(textResult.exitCode).toBe(0);
		expect(textResult.stdout).toBe("No open review comments.\n");

		// Verify JSON empty output.
		const jsonResult = await invokeCli(repo.dir, ["list", "--json"]);
		expect(jsonResult.exitCode).toBe(0);
		expect(JSON.parse(jsonResult.stdout)).toEqual([]);
	});

	it("formats single-line, range, and (before) pointers and filters by status", async () => {
		// Setup: seed two comments (one range after, one single-line before).
		const repo = await createTrackedRepo();
		const ws = await resolveWorkspace(repo.dir);
		await addComment(ws.storeFile, {
			path: "src/auth.ts",
			side: "after",
			startLine: 42,
			endLine: 48,
			body: "Check token expiry before refreshing here.",
		});
		await addComment(ws.storeFile, {
			path: "src/api.ts",
			side: "before",
			startLine: 19,
			endLine: 19,
			body: "Why was the retry backoff removed?",
		});

		// Verify default plain-text list matches DESIGN §4.2.
		const listText = await invokeCli(repo.dir, ["list"]);
		expect(listText.exitCode).toBe(0);
		expect(listText.stdout).toBe(
			"#1 src/auth.ts:42-48\nCheck token expiry before refreshing here.\n\n" +
				"#2 src/api.ts:19 (before)\nWhy was the retry backoff removed?\n",
		);

		// Resolve #1 and verify default list excludes it while --all and --json include it.
		const resolveRes = await invokeCli(repo.dir, ["resolve", "1"]);
		expect(resolveRes.exitCode).toBe(0);

		const openOnly = await invokeCli(repo.dir, ["list"]);
		expect(openOnly.stdout).toBe(
			"#2 src/api.ts:19 (before)\nWhy was the retry backoff removed?\n",
		);

		const allJson = await invokeCli(repo.dir, ["list", "--all", "--json"]);
		expect(allJson.exitCode).toBe(0);
		const parsed = JSON.parse(allJson.stdout) as Array<{
			id: number;
			status: string;
		}>;
		expect(parsed.map((c) => [c.id, c.status])).toEqual([
			[1, "resolved"],
			[2, "open"],
		]);
	});

	it("resolves multiple ids idempotently and rejects invalid or unknown ids", async () => {
		// Setup: seed comments #1 and #2.
		const repo = await createTrackedRepo();
		const ws = await resolveWorkspace(repo.dir);
		await addComment(ws.storeFile, {
			path: "src/auth.ts",
			side: "after",
			startLine: 1,
			endLine: 1,
			body: "First",
		});
		await addComment(ws.storeFile, {
			path: "src/auth.ts",
			side: "after",
			startLine: 2,
			endLine: 2,
			body: "Second",
		});

		// Reject non-integer id without modifying state.
		const invalidRes = await invokeCli(repo.dir, ["resolve", "abc"]);
		expect(invalidRes.exitCode).toBe(1);
		expect(invalidRes.stderr).toContain('Invalid comment id "abc"');

		// Reject unknown id mixed with valid id without partial update.
		const unknownRes = await invokeCli(repo.dir, ["resolve", "1", "42"]);
		expect(unknownRes.exitCode).toBe(1);
		expect(unknownRes.stderr).toContain("Comment #42 does not exist");
		expect((await readComments(ws.storeFile)).comments[0]?.status).toBe("open");

		// Resolve both valid ids, then repeat idempotently.
		expect((await invokeCli(repo.dir, ["resolve", "1", "2"])).exitCode).toBe(0);
		expect((await invokeCli(repo.dir, ["resolve", "1", "2"])).exitCode).toBe(0);
		expect(
			(await readComments(ws.storeFile)).comments.every(
				(c) => c.status === "resolved",
			),
		).toBe(true);
	});

	it("clears resolved comments only or all comments and resets nextId when empty", async () => {
		// Setup: seed two comments and resolve only #1.
		const repo = await createTrackedRepo();
		const ws = await resolveWorkspace(repo.dir);
		await addComment(ws.storeFile, {
			path: "src/auth.ts",
			side: "after",
			startLine: 1,
			endLine: 1,
			body: "Resolved one",
		});
		await addComment(ws.storeFile, {
			path: "src/auth.ts",
			side: "after",
			startLine: 2,
			endLine: 2,
			body: "Open one",
		});
		await invokeCli(repo.dir, ["resolve", "1"]);

		// Clear resolved only: #2 stays and nextId stays 3.
		const partialClear = await invokeCli(repo.dir, ["clear", "--resolved"]);
		expect(partialClear.exitCode).toBe(0);
		const afterPartial = await readComments(ws.storeFile);
		expect(afterPartial.comments.map((c) => c.id)).toEqual([2]);
		expect(afterPartial.nextId).toBe(3);

		// Clear all: list becomes empty and nextId resets to 1.
		const fullClear = await invokeCli(repo.dir, ["clear"]);
		expect(fullClear.exitCode).toBe(0);
		expect(await readComments(ws.storeFile)).toEqual({
			version: 1,
			nextId: 1,
			comments: [],
		});
	});

	it("exits non-zero outside a git repository and on invalid flags", async () => {
		// Setup: a directory outside any git repository.
		const nonGitDir = await mkdtemp(path.join(tmpdir(), "lcr-cli-nogit-"));
		tempDirsToClean.push(nonGitDir);

		// Expect clear diagnostic on stderr and non-zero exit code.
		const noRepo = await invokeCli(nonGitDir, ["list"]);
		expect(noRepo.exitCode).toBe(1);
		expect(noRepo.stderr).toContain("Not inside a git working tree");

		// Invalid flag should return Commander's non-zero exit code.
		const badFlag = await invokeCli(nonGitDir, ["list", "--bogus"]);
		expect(badFlag.exitCode).not.toBe(0);
		expect(badFlag.stderr).toContain("unknown option");
	});
});
