import { spawn } from "node:child_process";
import {
	mkdir,
	mkdtemp,
	readFile,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { workspaceDataDir } from "../../src/server/io/vcs/index.js";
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

/** Everything a test needs: a repo, an isolated data root and the CLI environment. */
type Fixture = {
	readonly repo: RepoHandle;
	readonly env: NodeJS.ProcessEnv;
	readonly dataDir: string;
};

const repos: RepoHandle[] = [];
const tempDirs: string[] = [];
const servers: ServerProcess[] = [];

afterEach(async () => {
	for (const server of servers.splice(0)) {
		server.child.kill("SIGKILL");
		await server.exited;
	}
	for (const repo of repos.splice(0)) {
		await repo.cleanup();
	}
	for (const dir of tempDirs.splice(0)) {
		await rm(dir, { recursive: true, force: true });
	}
});

/** Creates a repo with one commit and a private `XDG_DATA_HOME` for its data directory. */
async function makeFixture(): Promise<Fixture> {
	const repo = await makeRepo({
		commits: [{ message: "init", files: { "a.txt": "a\n" } }],
	});
	repos.push(repo);
	const xdg = await mkdtemp(path.join(tmpdir(), "lcr-xdg-"));
	tempDirs.push(xdg);
	const env = { ...process.env, XDG_DATA_HOME: xdg };
	return { repo, env, dataDir: workspaceDataDir({ path: repo.dir }, env) };
}

/** Starts a server for the fixture and registers it for cleanup. */
async function start(fixture: Fixture): Promise<ServerProcess> {
	const server = await startServerProcess(TEST_CLI_PATH, {
		cwd: fixture.repo.dir,
		env: fixture.env,
	});
	servers.push(server);
	return server;
}

/** Reads and parses a JSON file from the fixture's data directory. */
async function readDataJson(
	fixture: Fixture,
	name: string,
): Promise<Record<string, unknown>> {
	return JSON.parse(await readFile(path.join(fixture.dataDir, name), "utf8"));
}

/** Returns the pid of a process that has already exited. */
async function deadPid(): Promise<number> {
	const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
	await new Promise((resolve) => child.once("exit", resolve));
	return child.pid ?? 999_999;
}

/** Returns a port that nothing listens on (bound once, then released). */
async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as { port: number };
	await new Promise((resolve) => server.close(resolve));
	return port;
}

/** Answers `GET health` through the real socket with `token`. */
async function health(port: number, token: string): Promise<Response> {
	return fetch(`http://127.0.0.1:${port}/api/v1/health`, {
		headers: { authorization: `Bearer ${token}` },
	});
}

describe("server process [integration]", () => {
	it("start writes a 0600 server.json and prints a tokenised URL; stop removes it", async () => {
		// Setup: a temp repo and data root; run `lcr server start --no-open-browser`.
		// Expect: the data dir is 0700, server.json is 0600 and holds the printed port and token,
		// `health` answers; then `lcr server stop` exits 0, the start process exits 0,
		// server.json is gone and workspace.json records lastStoppedAt. The repo is untouched (C1).
		const fixture = await makeFixture();
		await assertRepoUntouched(fixture.repo, async () => {
			const server = await start(fixture);
			expect(server.alreadyRunning).toBe(false);

			expect((await stat(fixture.dataDir)).mode & 0o777).toBe(0o700);
			const descriptorPath = path.join(fixture.dataDir, "server.json");
			expect((await stat(descriptorPath)).mode & 0o777).toBe(0o600);
			const descriptor = await readDataJson(fixture, "server.json");
			expect(descriptor).toMatchObject({
				port: server.port,
				token: server.token,
				workspace: fixture.repo.dir,
				pid: server.child.pid,
			});
			expect((await health(server.port, server.token)).status).toBe(200);

			const stop = await runCliProcess(TEST_CLI_PATH, ["server", "stop"], {
				cwd: fixture.repo.dir,
				env: fixture.env,
			});
			expect(stop.exitCode).toBe(0);
			expect(await server.exited).toBe(0);

			await expect(stat(descriptorPath)).rejects.toThrow();
			const meta = await readDataJson(fixture, "workspace.json");
			expect(meta.workspace).toBe(fixture.repo.dir);
			expect(typeof meta.lastStoppedAt).toBe("number");
			expect(
				(await stat(path.join(fixture.dataDir, "workspace.json"))).mode & 0o777,
			).toBe(0o600);
		});
	});

	it("stops gracefully on SIGTERM", async () => {
		// Setup: a running server.
		// Expect: SIGTERM makes it exit 0 and delete server.json.
		const fixture = await makeFixture();
		const server = await start(fixture);
		server.child.kill("SIGTERM");
		expect(await server.exited).toBe(0);
		await expect(
			stat(path.join(fixture.dataDir, "server.json")),
		).rejects.toThrow();
	});

	it("a second start reports the running server and exits 0", async () => {
		// Setup: a running server; run `lcr server start` again in a subdirectory of the repo.
		// Expect: the second run prints the same URL, says it is already running and exits 0;
		// the first server keeps running.
		const fixture = await makeFixture();
		const first = await start(fixture);
		await mkdir(path.join(fixture.repo.dir, "sub"));
		const second = await startServerProcess(TEST_CLI_PATH, {
			cwd: path.join(fixture.repo.dir, "sub"),
			env: fixture.env,
		});
		expect(second.alreadyRunning).toBe(true);
		expect(second.url).toBe(first.url);
		expect(await second.exited).toBe(0);
		expect((await health(first.port, first.token)).status).toBe(200);
	});

	it("two concurrent starts leave exactly one server running", async () => {
		// Setup: spawn two `lcr server start` processes at the same time.
		// Expect: one runs the server, the other reports it and exits 0; both print the same URL
		// and server.json names the running one.
		const fixture = await makeFixture();
		const [a, b] = await Promise.all([start(fixture), start(fixture)]);
		const runners = [a, b].filter((s) => !s.alreadyRunning);
		const reporters = [a, b].filter((s) => s.alreadyRunning);
		expect(runners).toHaveLength(1);
		expect(reporters).toHaveLength(1);
		expect(reporters[0]?.url).toBe(runners[0]?.url);
		expect(await reporters[0]?.exited).toBe(0);
		const descriptor = await readDataJson(fixture, "server.json");
		expect(descriptor.pid).toBe(runners[0]?.child.pid);
	});

	it("takes over a server.json and start lock left behind by a dead process", async () => {
		// Setup: server.json naming a dead pid and a port nothing listens on, and a start.lock
		// held by a dead pid.
		// Expect: `lcr server start` starts a new server and rewrites server.json with its own
		// pid, port and token.
		const fixture = await makeFixture();
		await mkdir(fixture.dataDir, { recursive: true, mode: 0o700 });
		const pid = await deadPid();
		await writeFile(
			path.join(fixture.dataDir, "server.json"),
			JSON.stringify({
				pid,
				port: await freePort(),
				token: "stale-token",
				workspace: fixture.repo.dir,
				version: "0.0.1",
				startedAt: 1,
			}),
			{ mode: 0o600 },
		);
		await writeFile(path.join(fixture.dataDir, "start.lock"), String(pid), {
			mode: 0o600,
		});

		const server = await start(fixture);
		expect(server.alreadyRunning).toBe(false);
		const descriptor = await readDataJson(fixture, "server.json");
		expect(descriptor).toMatchObject({
			pid: server.child.pid,
			port: server.port,
			token: server.token,
		});
	});

	it("a server.json with another version makes `lcr agent pending` fail with the restart hint", async () => {
		// Setup: a running server whose server.json is rewritten to claim another version.
		// Expect: `lcr agent pending` exits non-zero and tells the user to stop and start the
		// server; `lcr server stop` (which skips the version check) still stops it.
		const fixture = await makeFixture();
		const server = await start(fixture);
		const descriptorPath = path.join(fixture.dataDir, "server.json");
		const descriptor = await readDataJson(fixture, "server.json");
		await writeFile(
			descriptorPath,
			JSON.stringify({ ...descriptor, version: "99.0.0" }),
		);

		const pending = await runCliProcess(TEST_CLI_PATH, ["agent", "pending"], {
			cwd: fixture.repo.dir,
			env: fixture.env,
		});
		expect(pending.exitCode).not.toBe(0);
		expect(pending.stderr).toContain("99.0.0");
		expect(pending.stderr).toContain("lcr server stop");
		expect(pending.stderr).toContain("lcr server start");

		const stop = await runCliProcess(TEST_CLI_PATH, ["server", "stop"], {
			cwd: fixture.repo.dir,
			env: fixture.env,
		});
		expect(stop.exitCode).toBe(0);
		expect(await server.exited).toBe(0);
	});

	it("start outside a git repo fails with the not-a-repo message", async () => {
		// Setup: an empty temp directory that is not in any git repo.
		// Expect: `lcr server start` exits non-zero and says the directory is not in a git repo (W7).
		const dir = await mkdtemp(path.join(tmpdir(), "lcr-norepo-"));
		tempDirs.push(dir);
		const result = await runCliProcess(
			TEST_CLI_PATH,
			["server", "start", "--no-open-browser"],
			{ cwd: dir, env: { ...process.env, XDG_DATA_HOME: dir } },
		);
		expect(result.exitCode).not.toBe(0);
		expect(result.stderr).toContain("not inside a git repository");
	});
});
