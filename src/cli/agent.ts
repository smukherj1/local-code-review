import type { Command } from "commander";
import type { z } from "zod";
import {
	AGENT_LABEL_HEADER,
	AgentLabelSchema,
	API_PREFIX,
	AuthorPendingResponseSchema,
	AuthorStatusResponseSchema,
	AuthorThreadSchema,
	CommentDtoSchema,
	DEFAULT_AGENT_LABEL,
	ErrorBody,
	type FindServerOptions,
	type ServerHandle,
	type TextSink,
} from "../shared/index.js";
import { formatPending, formatThread } from "./format.js";

/**
 * Subset of CLI dependencies needed by `lcr agent *` subcommands.
 */
export type AgentCliDeps = {
	/** Finds the healthy server for a directory's Workspace (`server/main.ts`). */
	readonly findRunningServer: (
		cwd: string,
		options?: FindServerOptions,
	) => Promise<ServerHandle>;
	/** Standard output: formatted Threads, JSON, or confirmation lines. */
	readonly stdout: TextSink;
	/** Standard input, read by `lcr agent comment <id> -`. */
	readonly stdin: NodeJS.ReadableStream;
	/** Process environment (`LCR_AGENT`, `XDG_DATA_HOME`, etc.). */
	readonly env: Readonly<Record<string, string | undefined>>;
	/** Working directory used to resolve the Workspace. */
	readonly cwd: string;
};

/**
 * Registers all `lcr agent *` subcommands (`pending`, `show`, `comment`, `resolve`, `reopen`)
 * on the root `program` (PRD §9, DESIGN §6).
 *
 * @param program - Root commander program.
 * @param deps - Injected server lookup, streams, environment, and working directory.
 * @param setExitCode - Callback to record the command's exit code.
 */
export function registerAgentCommands(
	program: Command,
	deps: AgentCliDeps,
	setExitCode: (code: number) => void,
): void {
	const agent = program
		.command("agent")
		.description("Commands for the coding agent (the Author)")
		.option(
			"--as <label>",
			"Author label (overrides LCR_AGENT; default: agent)",
		);

	agent
		.command("pending")
		.description("List the Threads waiting on the Author and exit")
		.option("--json", "Output structured JSON instead of plain text", false)
		.option(
			"--as <label>",
			"Author label (overrides LCR_AGENT; default: agent)",
		)
		.action(async (opts: { json: boolean; as?: string }) => {
			const label = resolveAgentLabel(opts.as, agent.opts().as, deps.env);
			setExitCode(await runAgentPending(deps, label, opts.json));
		});

	agent
		.command("show")
		.description("Show one Thread in full")
		.argument("<id>", "Thread id (e.g. 12 or #12)")
		.option("--json", "Output structured JSON instead of plain text", false)
		.option(
			"--as <label>",
			"Author label (overrides LCR_AGENT; default: agent)",
		)
		.action(async (rawId: string, opts: { json: boolean; as?: string }) => {
			const threadId = parseCliThreadId(rawId);
			const label = resolveAgentLabel(opts.as, agent.opts().as, deps.env);
			setExitCode(await runAgentShow(deps, threadId, label, opts.json));
		});

	agent
		.command("comment")
		.description("Post a Comment on a Thread as the Author")
		.argument("<id>", "Thread id (e.g. 12 or #12)")
		.argument("[markdown]", "Markdown body, or '-' to read from stdin")
		.option(
			"--as <label>",
			"Author label (overrides LCR_AGENT; default: agent)",
		)
		.action(
			async (
				rawId: string,
				markdown: string | undefined,
				opts: { as?: string },
			) => {
				const threadId = parseCliThreadId(rawId);
				const label = resolveAgentLabel(opts.as, agent.opts().as, deps.env);
				const body = await resolveCommentBody(markdown, deps.stdin);
				setExitCode(await runAgentComment(deps, threadId, body, label));
			},
		);

	agent
		.command("resolve")
		.description(
			'Resolve a Thread immediately (recommended: include a closing Comment with -m, e.g. -m "Renamed in foo.ts:12")',
		)
		.argument("<id>", "Thread id (e.g. 12 or #12)")
		.option(
			"-m, --message <markdown>",
			"Closing Comment explaining how the Thread was addressed (strongly recommended)",
		)
		.option(
			"--as <label>",
			"Author label (overrides LCR_AGENT; default: agent)",
		)
		.action(async (rawId: string, opts: { message?: string; as?: string }) => {
			const threadId = parseCliThreadId(rawId);
			const label = resolveAgentLabel(opts.as, agent.opts().as, deps.env);
			setExitCode(
				await runAgentStatus(deps, threadId, "resolve", label, opts.message),
			);
		});

	agent
		.command("reopen")
		.description("Reopen a Resolved Thread immediately")
		.argument("<id>", "Thread id (e.g. 12 or #12)")
		.option(
			"-m, --message <markdown>",
			"Optional Comment explaining why it was reopened",
		)
		.option(
			"--as <label>",
			"Author label (overrides LCR_AGENT; default: agent)",
		)
		.action(async (rawId: string, opts: { message?: string; as?: string }) => {
			const threadId = parseCliThreadId(rawId);
			const label = resolveAgentLabel(opts.as, agent.opts().as, deps.env);
			setExitCode(
				await runAgentStatus(deps, threadId, "reopen", label, opts.message),
			);
		});
}

/**
 * Executes `lcr agent pending [--json]`.
 */
async function runAgentPending(
	deps: AgentCliDeps,
	label: string,
	asJson: boolean,
): Promise<number> {
	const handle = await deps.findRunningServer(deps.cwd, { env: deps.env });
	const data = await requestAgentJson(
		handle,
		"/agent/pending",
		{ method: "GET", label },
		AuthorPendingResponseSchema,
	);
	deps.stdout.write(
		asJson ? `${JSON.stringify(data, null, 2)}\n` : formatPending(data),
	);
	return 0;
}

/**
 * Executes `lcr agent show <id> [--json]`.
 */
async function runAgentShow(
	deps: AgentCliDeps,
	threadId: number,
	label: string,
	asJson: boolean,
): Promise<number> {
	const handle = await deps.findRunningServer(deps.cwd, { env: deps.env });
	const data = await requestAgentJson(
		handle,
		`/agent/threads/${threadId}`,
		{ method: "GET", label },
		AuthorThreadSchema,
	);
	deps.stdout.write(
		asJson ? `${JSON.stringify(data, null, 2)}\n` : formatThread(data),
	);
	return 0;
}

/**
 * Executes `lcr agent comment <id> [<markdown> | -]`.
 */
async function runAgentComment(
	deps: AgentCliDeps,
	threadId: number,
	body: string,
	label: string,
): Promise<number> {
	const handle = await deps.findRunningServer(deps.cwd, { env: deps.env });
	await requestAgentJson(
		handle,
		`/agent/threads/${threadId}/comments`,
		{ method: "POST", label, body: { body } },
		CommentDtoSchema,
	);
	deps.stdout.write(`Commented on Thread #${threadId}.\n`);
	return 0;
}

/**
 * Executes `lcr agent resolve <id> [-m <markdown>]` or `lcr agent reopen <id> [-m <markdown>]`.
 */
async function runAgentStatus(
	deps: AgentCliDeps,
	threadId: number,
	action: "resolve" | "reopen",
	label: string,
	message: string | undefined,
): Promise<number> {
	if (message !== undefined && message.trim().length === 0) {
		throw new Error("Comment message (-m) must not be empty.");
	}
	const handle = await deps.findRunningServer(deps.cwd, { env: deps.env });
	const payload = message === undefined ? {} : { body: message };
	const result = await requestAgentJson(
		handle,
		`/agent/threads/${threadId}/${action}`,
		{ method: "POST", label, body: payload },
		AuthorStatusResponseSchema,
	);

	if (action === "resolve") {
		deps.stdout.write(
			result.changed
				? `Resolved Thread #${threadId}.\n`
				: `Thread #${threadId} was already resolved (no change).\n`,
		);
	} else {
		deps.stdout.write(
			result.changed
				? `Reopened Thread #${threadId}.\n`
				: `Thread #${threadId} was already open (no change).\n`,
		);
	}
	return 0;
}

/**
 * Parses a CLI Thread id argument accepting either `12` or `#12`.
 */
function parseCliThreadId(raw: string): number {
	const normalized = raw.startsWith("#") ? raw.slice(1) : raw;
	if (!/^[1-9]\d*$/.test(normalized)) {
		throw new Error(
			`invalid Thread id "${raw}" (expected a positive integer such as 12 or #12)`,
		);
	}
	const parsed = Number(normalized);
	if (!Number.isSafeInteger(parsed)) {
		throw new Error(`Thread id "${raw}" is out of range`);
	}
	return parsed;
}

/**
 * Resolves and validates the Author label from `--as`, `LCR_AGENT`, or the default `"agent"`.
 */
function resolveAgentLabel(
	subcommandAs: string | undefined,
	parentAs: unknown,
	env: Readonly<Record<string, string | undefined>>,
): string {
	const candidate =
		subcommandAs ??
		(typeof parentAs === "string" ? parentAs : undefined) ??
		env.LCR_AGENT ??
		DEFAULT_AGENT_LABEL;
	const parsed = AgentLabelSchema.safeParse(candidate);
	if (!parsed.success) {
		throw new Error(
			`invalid agent label "${candidate}": must be 1–64 printable characters`,
		);
	}
	return parsed.data;
}

/**
 * Reads the Comment Markdown body from the CLI argument or stdin (`-` or omitted).
 */
async function resolveCommentBody(
	markdown: string | undefined,
	stdin: NodeJS.ReadableStream,
): Promise<string> {
	const raw =
		markdown === undefined || markdown === "-"
			? await readAllStdin(stdin)
			: markdown;
	// Strip a single trailing newline when piped from stdin, preserving internal formatting.
	const body =
		markdown === undefined || markdown === "-"
			? raw.replace(/\r?\n$/, "")
			: raw;
	if (body.trim().length === 0) {
		throw new Error("comment body cannot be empty");
	}
	return body;
}

/**
 * Collects all UTF-8 text from `stream` until EOF.
 */
async function readAllStdin(stream: NodeJS.ReadableStream): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of stream) {
		chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
	}
	return Buffer.concat(chunks).toString("utf8");
}

/**
 * Calls an authenticated `/api/v1/agent/*` endpoint, surfaces structured API errors cleanly,
 * and validates the JSON response against `schema`.
 */
async function requestAgentJson<T>(
	handle: ServerHandle,
	routePath: string,
	options: {
		readonly method: "GET" | "POST";
		readonly label: string;
		readonly body?: unknown;
	},
	schema: z.ZodType<T>,
): Promise<T> {
	const headers: Record<string, string> = {
		authorization: `Bearer ${handle.token}`,
		[AGENT_LABEL_HEADER]: options.label,
	};
	let bodyText: string | undefined;
	if (options.body !== undefined) {
		headers["content-type"] = "application/json";
		bodyText = JSON.stringify(options.body);
	}

	const url = `${handle.baseUrl}${API_PREFIX}${routePath}`;
	const response = await fetch(url, {
		method: options.method,
		headers,
		body: bodyText,
	}).catch((error: unknown) => {
		throw new Error(`failed to reach the server at ${handle.baseUrl}`, {
			cause: error,
		});
	});

	if (!response.ok) {
		throw new Error(await formatHttpError(response));
	}

	let rawJson: unknown;
	try {
		rawJson = await response.json();
	} catch (error) {
		throw new Error(`server returned invalid JSON for ${routePath}`, {
			cause: error,
		});
	}

	const parsed = schema.safeParse(rawJson);
	if (!parsed.success) {
		throw new Error(
			`server response for ${routePath} failed schema validation`,
		);
	}
	return parsed.data;
}

/**
 * Extracts the server's `ErrorBody.error.message` when available, falling back to HTTP status text.
 */
async function formatHttpError(response: Response): Promise<string> {
	const text = await response.text();
	try {
		const parsed = ErrorBody.safeParse(JSON.parse(text));
		if (parsed.success) {
			return parsed.data.error.message;
		}
	} catch {
		// Non-JSON error body; fall through to raw status/text.
	}
	return `server returned HTTP ${response.status}: ${text.trim() || response.statusText}`;
}
