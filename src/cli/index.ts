import { Command, CommanderError } from "commander";
import {
	clearComments,
	readComments,
	resolveComments,
	resolveWorkspace,
	StoreError,
} from "../store/index.js";
import { formatCommentListJson, formatCommentListText } from "./format.js";

/** Strict pattern matching a positive base-10 integer Comment ID. */
const POSITIVE_INT_PATTERN = /^[1-9]\d*$/;

/** CLI package version reported by `lcr --version`. */
const CLI_VERSION = "0.0.1";

/**
 * Minimal writable text destination injected into the CLI for testability.
 */
export type TextSink = {
	/** Appends text to the output stream. */
	write(chunk: string): unknown;
};

/**
 * External dependencies injected into `runCli`.
 */
export type CliDeps = {
	/** Standard output destination for command results and help text. */
	readonly stdout: TextSink;
	/** Standard error destination for diagnostics. */
	readonly stderr: TextSink;
	/** Working directory used to locate the enclosing git Workspace. */
	readonly cwd: string;
};

/** Mutable container capturing exit codes returned by Commander actions. */
type RunState = { exitCode: number };

/**
 * Executes the `lcr` CLI (`list`, `resolve`, `clear`).
 *
 * Bare `lcr` prints help and exits `0`. Errors are written to `deps.stderr` prefixed with `lcr: `.
 *
 * @param argv - Process argument vector (typically `process.argv`).
 * @param deps - Injected output streams and working directory.
 * @returns Exit code (`0` on success, non-zero on failure).
 */
export async function runCli(argv: string[], deps: CliDeps): Promise<number> {
	const state: RunState = { exitCode: 0 };
	const program = buildProgram(deps, state);

	if (argv.length <= 2) {
		program.outputHelp();
		return 0;
	}

	try {
		await program.parseAsync(argv);
		return state.exitCode;
	} catch (error) {
		if (error instanceof CommanderError) {
			return error.exitCode;
		}
		deps.stderr.write(`lcr: ${formatErrorMessage(error)}\n`);
		return 1;
	}
}

/**
 * Constructs the Commander program with subcommands routed to `deps`.
 */
function buildProgram(deps: CliDeps, state: RunState): Command {
	const program = new Command()
		.name("lcr")
		.version(CLI_VERSION)
		.description("Local code review CLI sharing <git-dir>/lcr/comments.json.")
		// Subcommands inherit both settings so Commander never exits the host process.
		.exitOverride()
		.configureOutput({
			writeOut: (text) => deps.stdout.write(text),
			writeErr: (text) => deps.stderr.write(text),
		});

	program
		.command("list")
		.description("List review comments")
		.option("--all", "Include resolved comments", false)
		.option("--json", "Output comments as a JSON array", false)
		.action(async (options: { all: boolean; json: boolean }) => {
			state.exitCode = await runListCommand(deps, options);
		});

	program
		.command("resolve")
		.description("Mark one or more comments as resolved")
		.argument("<ids...>", "Positive integer comment IDs to resolve")
		.action(async (rawIds: string[]) => {
			state.exitCode = await runResolveCommand(deps, rawIds);
		});

	program
		.command("clear")
		.description("Delete all comments, or only resolved comments")
		.option("--resolved", "Delete only resolved comments", false)
		.action(async (options: { resolved: boolean }) => {
			state.exitCode = await runClearCommand(deps, options);
		});

	return program;
}

/**
 * Implements `lcr list [--all] [--json]`.
 */
async function runListCommand(
	deps: CliDeps,
	options: { readonly all: boolean; readonly json: boolean },
): Promise<number> {
	const workspace = await resolveWorkspace(deps.cwd);
	const store = await readComments(workspace.storeFile);
	const matching = options.all
		? store.comments
		: store.comments.filter((comment) => comment.status === "open");

	deps.stdout.write(
		options.json
			? formatCommentListJson(matching)
			: formatCommentListText(matching),
	);
	return 0;
}

/**
 * Implements `lcr resolve <id> [id...]`.
 */
async function runResolveCommand(
	deps: CliDeps,
	rawIds: readonly string[],
): Promise<number> {
	const ids = rawIds.map(parseCommentId);
	const workspace = await resolveWorkspace(deps.cwd);
	await resolveComments(workspace.storeFile, ids);
	return 0;
}

/**
 * Implements `lcr clear [--resolved]`.
 */
async function runClearCommand(
	deps: CliDeps,
	options: { readonly resolved: boolean },
): Promise<number> {
	const workspace = await resolveWorkspace(deps.cwd);
	await clearComments(workspace.storeFile, { resolvedOnly: options.resolved });
	return 0;
}

/**
 * Strictly parses a positive base-10 integer Comment ID.
 *
 * @throws {StoreError} With code `"invalid-input"` for non-integer, zero, or negative arguments.
 */
function parseCommentId(raw: string): number {
	if (!POSITIVE_INT_PATTERN.test(raw)) {
		throw new StoreError(
			"invalid-input",
			`Invalid comment id "${raw}" (expected a positive integer).`,
		);
	}
	const value = Number(raw);
	if (!Number.isSafeInteger(value)) {
		throw new StoreError(
			"invalid-input",
			`Comment id "${raw}" is outside the safe integer range.`,
		);
	}
	return value;
}

/**
 * Formats an error and its cause chain into a concise single-line message.
 */
function formatErrorMessage(error: unknown): string {
	if (!(error instanceof Error)) {
		return String(error);
	}
	return error.cause === undefined
		? error.message
		: `${error.message} (${formatErrorMessage(error.cause)})`;
}
