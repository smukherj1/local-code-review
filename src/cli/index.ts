import { Command, CommanderError } from "commander";
import {
	API_PREFIX,
	type FindServerOptions,
	PACKAGE_VERSION,
	type ServerHandle,
	type StartResult,
	type StartServerOptions,
	type TextSink,
} from "../shared/index.js";

/**
 * Everything the CLI needs from the outside world, injected so tests can replace it.
 */
export type CliDeps = {
	/** Starts the server, or reports the running one (`server/main.ts`). */
	readonly startServer: (options: StartServerOptions) => Promise<StartResult>;
	/** Finds the healthy server for a directory's Workspace (`server/main.ts`). */
	readonly findRunningServer: (
		cwd: string,
		options?: FindServerOptions,
	) => Promise<ServerHandle>;
	/** Standard output: command results and help. */
	readonly stdout: TextSink;
	/** Standard error: errors, the server URL and server logs. */
	readonly stderr: TextSink;
	/** Standard input, read by commands that take a body from `-` (M7). */
	readonly stdin: NodeJS.ReadableStream;
	/** Process environment. */
	readonly env: Readonly<Record<string, string | undefined>>;
	/** Directory the command runs in; its Workspace is used. */
	readonly cwd: string;
};

/**
 * Runs the lcr CLI.
 *
 * Bare `lcr` prints help that mentions `lcr server start` and starts nothing (W8).
 * `lcr server start` runs the server in the foreground until it stops.
 *
 * @param argv - Process argument vector (typically `process.argv`).
 * @param deps - Injected server functions, streams, environment and directory.
 * @returns Exit code: 0 on success, non-zero on failure. Failures print `lcr: <message>` to stderr.
 */
export async function runCli(argv: string[], deps: CliDeps): Promise<number> {
	const state = { exitCode: 0 };
	const program = buildProgram(deps, state);

	if (argv.length <= 2) {
		program.outputHelp();
		return 0;
	}

	try {
		await program.parseAsync(argv);
		return state.exitCode;
	} catch (error) {
		// Commander has already printed its own message (help, version, usage errors).
		if (error instanceof CommanderError) {
			return error.exitCode;
		}
		deps.stderr.write(`lcr: ${errorMessage(error)}\n`);
		return 1;
	}
}

/**
 * Mutable exit code set by command actions, since commander actions return nothing.
 */
type RunState = { exitCode: number };

/**
 * Constructs the commander program with its output routed to `deps`.
 */
function buildProgram(deps: CliDeps, state: RunState): Command {
	const program = new Command()
		.name("lcr")
		.version(PACKAGE_VERSION)
		.description("Local code review. Run `lcr server start` to begin.")
		// Subcommands created below inherit both settings, so commander never calls
		// `process.exit` or writes to the real streams.
		.exitOverride()
		.configureOutput({
			writeOut: (text) => deps.stdout.write(text),
			writeErr: (text) => deps.stderr.write(text),
		});

	const server = program
		.command("server")
		.description("Manage the local review server");

	server
		.command("start")
		.description("Start the review server for this Workspace")
		.option("--no-open-browser", "Do not open the browser automatically")
		.action(async (opts: { openBrowser: boolean }) => {
			state.exitCode = await serverStart(deps, opts.openBrowser);
		});

	server
		.command("stop")
		.description("Stop the review server for this Workspace")
		.action(async () => {
			state.exitCode = await serverStop(deps);
		});

	const agent = program
		.command("agent")
		.description("Commands for the coding agent (the Author)");

	agent
		.command("pending")
		.description("List the Threads waiting on the Author")
		.action(async () => {
			// Finding the server checks its version; the request itself arrives in M7.
			await deps.findRunningServer(deps.cwd, { env: deps.env });
			throw new Error("lcr agent pending is not implemented yet");
		});

	return program;
}

/**
 * Runs `lcr server start`: starts the server and waits until it closes, or reports the
 * running one and returns at once (W2, W3).
 *
 * @returns Exit code 0.
 */
async function serverStart(
	deps: CliDeps,
	openBrowser: boolean,
): Promise<number> {
	const result = await deps.startServer({
		cwd: deps.cwd,
		openBrowser,
		log: deps.stderr,
		env: deps.env,
	});
	if (!result.alreadyRunning) {
		await result.closed;
	}
	return 0;
}

/**
 * Runs `lcr server stop` by calling `POST control/shutdown` (DESIGN §5.7). It skips the
 * version check so an old server can always be stopped. With no server running it reports
 * that and succeeds, so stopping is idempotent.
 *
 * @returns Exit code 0 when the server stopped or none was running.
 * @throws {Error} If the shutdown request fails.
 */
async function serverStop(deps: CliDeps): Promise<number> {
	let handle: ServerHandle;
	try {
		handle = await deps.findRunningServer(deps.cwd, {
			checkVersion: false,
			env: deps.env,
		});
	} catch (error) {
		if (isNoServerError(error)) {
			deps.stderr.write("lcr: no server is running in this Workspace\n");
			return 0;
		}
		throw error;
	}

	const response = await fetch(
		`${handle.baseUrl}${API_PREFIX}/control/shutdown`,
		{
			method: "POST",
			headers: { authorization: `Bearer ${handle.token}` },
		},
	).catch((error: unknown) => {
		throw new Error(`failed to reach the server at ${handle.baseUrl}`, {
			cause: error,
		});
	});
	if (!response.ok) {
		throw new Error(
			`the server refused to stop (HTTP ${response.status}): ${await response.text()}`,
		);
	}
	deps.stderr.write(`lcr: stopped the server for ${handle.workspace}\n`);
	return 0;
}

/**
 * Reports whether `error` is the "no server running" lookup failure.
 */
function isNoServerError(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		(error as { code?: unknown }).code === "no-server"
	);
}

/**
 * Extracts a printable message from any thrown value, followed by the messages of its
 * `cause` chain so the root failure is visible.
 */
function errorMessage(error: unknown): string {
	if (!(error instanceof Error)) {
		return String(error);
	}
	return error.cause === undefined
		? error.message
		: `${error.message} (${errorMessage(error.cause)})`;
}
