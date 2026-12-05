import { type ChildProcess, execFile, spawn } from "node:child_process";

/** How long `startServerProcess` waits for the server to print its URL. */
const START_TIMEOUT_MS = 15_000;

/** Pattern of the tokenised URL that `lcr server start` prints to stderr. */
const URL_PATTERN = /http:\/\/127\.0\.0\.1:(\d+)\/\?t=([A-Za-z0-9_-]+)/;

/**
 * Result of running one CLI command to completion.
 */
export type CliRun = {
	/** Process exit code (`null` if killed by a signal). */
	readonly exitCode: number | null;
	/** Everything written to stdout. */
	readonly stdout: string;
	/** Everything written to stderr. */
	readonly stderr: string;
};

/**
 * A `lcr server start` child process that has printed its URL.
 */
export type ServerProcess = {
	/** The child process. */
	readonly child: ChildProcess;
	/** Tokenised URL printed by the server. */
	readonly url: string;
	/** Port parsed from the URL. */
	readonly port: number;
	/** Token parsed from the URL. */
	readonly token: string;
	/** Whether the process reported an already-running server instead of starting one. */
	readonly alreadyRunning: boolean;
	/** Resolves with the exit code once the process exits. */
	readonly exited: Promise<number | null>;
	/** Returns everything written to stderr so far. */
	stderr(): string;
};

/**
 * Runs `node <cli> ...args` to completion.
 *
 * @param cliPath - Path of the bundled CLI (`dist/lcr.js` or the test bundle), or an installed `lcr` binary.
 * @param args - CLI arguments.
 * @param options - Working directory and environment.
 * @returns Exit code and captured output; never rejects on a non-zero exit.
 */
export function runCliProcess(
	cliPath: string,
	args: readonly string[],
	options: {
		readonly cwd: string;
		readonly env: NodeJS.ProcessEnv;
		readonly stdin?: string;
	},
): Promise<CliRun> {
	const [command, commandArgs] = commandFor(cliPath, args);
	return new Promise((resolve) => {
		const child = execFile(
			command,
			commandArgs,
			{ cwd: options.cwd, env: options.env, encoding: "utf8" },
			(error, stdout, stderr) => {
				const code =
					error === null ? 0 : ((error as { code?: unknown }).code ?? null);
				resolve({
					exitCode: typeof code === "number" ? code : null,
					stdout,
					stderr,
				});
			},
		);
		if (options.stdin !== undefined) {
			child.stdin?.end(options.stdin, "utf8");
		}
	});
}

/**
 * Spawns `lcr server start --no-open-browser` and waits until it prints its URL.
 *
 * @param cliPath - Path of the bundled CLI, or an installed `lcr` binary.
 * @param options - Working directory and environment.
 * @returns The running process with its URL, port and token.
 * @throws {Error} If no URL is printed within `START_TIMEOUT_MS` or the process exits first.
 */
export function startServerProcess(
	cliPath: string,
	options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv },
): Promise<ServerProcess> {
	const [command, args] = commandFor(cliPath, [
		"server",
		"start",
		"--no-open-browser",
	]);
	const child = spawn(command, args, {
		cwd: options.cwd,
		env: options.env,
		stdio: ["ignore", "ignore", "pipe"],
	});
	let stderr = "";
	const exited = new Promise<number | null>((resolve) =>
		child.once("exit", (code) => resolve(code)),
	);

	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			reject(new Error(`server start printed no URL in time:\n${stderr}`));
		}, START_TIMEOUT_MS);
		exited.then((code) => {
			clearTimeout(timer);
			const match = URL_PATTERN.exec(stderr);
			if (match === null) {
				reject(new Error(`server start exited (${code}) early:\n${stderr}`));
			}
		});
		child.stderr?.setEncoding("utf8");
		child.stderr?.on("data", (chunk: string) => {
			const before = URL_PATTERN.exec(stderr);
			stderr += chunk;
			const match = URL_PATTERN.exec(stderr);
			if (before !== null || match === null) {
				return;
			}
			clearTimeout(timer);
			resolve({
				child,
				url: match[0],
				port: Number(match[1]),
				token: match[2] ?? "",
				alreadyRunning: stderr.includes("already running"),
				exited,
				stderr: () => stderr,
			});
		});
	});
}

/**
 * Chooses how to run `cliPath`: `.js` bundles run through the current Node binary,
 * anything else (an installed `lcr` shim) runs directly.
 */
function commandFor(
	cliPath: string,
	args: readonly string[],
): [string, string[]] {
	return cliPath.endsWith(".js")
		? [process.execPath, [cliPath, ...args]]
		: [cliPath, [...args]];
}
