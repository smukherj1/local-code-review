import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { getRequestListener } from "@hono/node-server";
import type { Hono } from "hono";
import {
	type FindServerOptions,
	PACKAGE_VERSION,
	type ServerDescriptor,
	type ServerHandle,
	type StartResult,
	type StartServerOptions,
	type TextSink,
} from "../shared/index.js";
import { createApp, EMBEDDED_UI, type LogFn } from "./http/index.js";
import {
	createGitVcs,
	resolveWorkspace,
	type Workspace,
	workspaceDataDir,
} from "./io/vcs/index.js";
import { startWatcher, type WatcherHandle } from "./io/watch/index.js";
import {
	acquireStartLock,
	ensureDataDir,
	probeServer,
	readDescriptor,
	recordStart,
	recordStop,
	removeDescriptor,
	writeDescriptor,
} from "./process/index.js";
import { createEventBus, createReviewService } from "./services/index.js";
import { openStore } from "./storage/index.js";

/**
 * Failure codes of `findRunningServer`.
 * - `"no-server"`: No healthy server serves this Workspace (W6).
 * - `"version-mismatch"`: The running server's version differs from this CLI's (DESIGN §5.7).
 */
export type ServerLookupErrorCode = "no-server" | "version-mismatch";

/**
 * Error thrown by `findRunningServer` with a message that tells the user what to run next.
 */
export class ServerLookupError extends Error {
	/** Machine-readable failure classification. */
	readonly code: ServerLookupErrorCode;

	/**
	 * @param code - Failure classification.
	 * @param message - User-facing message including the hint.
	 */
	constructor(code: ServerLookupErrorCode, message: string) {
		super(message);
		this.name = "ServerLookupError";
		this.code = code;
	}
}

/** Address the server binds to; loopback only (SEC1). */
const BIND_HOST = "127.0.0.1";

/** Size of the random per-launch token in bytes, before base64url encoding (SEC2). */
const TOKEN_BYTES = 32;

/** Time allowed for open connections to finish after a shutdown begins, before they are cut. */
const SHUTDOWN_GRACE_MS = 1_000;

/** Signals that stop the foreground server gracefully. */
const STOP_SIGNALS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM"];

/**
 * Starts the review server for the Workspace containing `options.cwd`, or reports the one
 * already running there (W2, W3, DESIGN §5.7).
 *
 * Steps: resolve the Workspace; if a healthy server already runs, print and open its URL;
 * otherwise take the `O_EXCL` start lock (a stale lock is taken over), check again, bind
 * `127.0.0.1` on a random port, write `server.json` and `workspace.json` (mode `0600`),
 * print the tokenised URL and open it unless `openBrowser` is false.
 *
 * Side effects: creates the data directory (`0700`), binds a TCP port, writes descriptor files,
 * may spawn the platform's URL opener, and installs SIGINT/SIGTERM handlers until shutdown.
 * A shutdown (signal, `stop()` or `POST control/shutdown`) deletes `server.json` and sets
 * `lastStoppedAt` in `workspace.json`.
 *
 * @param options - Directory, browser flag, log sink and optional environment.
 * @returns Whether a server was already running, its URL, and for a new server `stop()` and `closed`.
 * @throws {VcsError} If the directory is not in a git repo or git is missing or too old (W7, C9).
 * @throws {Error} If the lock, the port or the descriptor files cannot be taken or written.
 */
export async function startServer(
	options: StartServerOptions,
): Promise<StartResult> {
	const env = { ...(options.env ?? process.env) };
	const workspace = await resolveWorkspace(options.cwd, env);
	const dataDir = workspaceDataDir(workspace, env);
	await ensureDataDir(dataDir);

	const existing = await findHealthyDescriptor(dataDir, workspace.path);
	if (existing !== null) {
		return reportRunning(existing, options);
	}

	const release = await acquireStartLock(dataDir);
	try {
		// Another start may have finished while this one waited for the lock.
		const raced = await findHealthyDescriptor(dataDir, workspace.path);
		if (raced !== null) {
			return reportRunning(raced, options);
		}
		return await launch(workspace, dataDir, env, options);
	} finally {
		await release();
	}
}

/**
 * Finds the healthy server for the Workspace containing `cwd` (W5).
 *
 * @param cwd - Directory the command ran in.
 * @param options - Whether to check the version (skipped by `lcr server stop`) and the environment.
 * @returns A handle with the server's base URL and token.
 * @throws {ServerLookupError} `"no-server"` if no healthy server answers for this Workspace (W6),
 *   or `"version-mismatch"` if its version differs from this CLI's.
 * @throws {VcsError} If `cwd` is not in a git repo or git is missing or too old (W7, C9).
 */
export async function findRunningServer(
	cwd: string,
	options: FindServerOptions = {},
): Promise<ServerHandle> {
	const env = { ...(options.env ?? process.env) };
	const workspace = await resolveWorkspace(cwd, env);
	const dataDir = workspaceDataDir(workspace, env);
	const descriptor = await findHealthyDescriptor(dataDir, workspace.path);
	if (descriptor === null) {
		throw new ServerLookupError(
			"no-server",
			`no lcr server is running for ${workspace.path}; run "lcr server start" in this Workspace`,
		);
	}
	const checkVersion = options.checkVersion ?? true;
	if (checkVersion && descriptor.version !== PACKAGE_VERSION) {
		throw new ServerLookupError(
			"version-mismatch",
			`the lcr server for ${workspace.path} runs version ${descriptor.version} but this lcr is ${PACKAGE_VERSION}; restart the server with \`lcr server stop\` then \`lcr server start\``,
		);
	}
	return {
		baseUrl: `http://${BIND_HOST}:${descriptor.port}`,
		token: descriptor.token,
		workspace: descriptor.workspace,
		version: descriptor.version,
		pid: descriptor.pid,
	};
}

/**
 * Reads `server.json` and returns it only if its server answers the health check for
 * `workspacePath`. A missing, malformed or dead descriptor gives `null` and is later taken over.
 */
async function findHealthyDescriptor(
	dataDir: string,
	workspacePath: string,
): Promise<ServerDescriptor | null> {
	const descriptor = await readDescriptor(dataDir);
	if (descriptor === null) {
		return null;
	}
	const health = await probeServer(descriptor, workspacePath);
	return health === null ? null : descriptor;
}

/**
 * Prints and (optionally) opens the URL of a server that is already running (W3).
 */
function reportRunning(
	descriptor: ServerDescriptor,
	options: StartServerOptions,
): StartResult {
	const url = tokenUrl(descriptor.port, descriptor.token);
	options.log.write(
		`lcr server already running for ${descriptor.workspace}\n${url}\n`,
	);
	if (options.openBrowser) {
		openInBrowser(url);
	}
	return { alreadyRunning: true, url };
}

/**
 * Opens the Store and VCS adapters, binds the HTTP server, writes the descriptor files,
 * and announces the URL.
 *
 * Precondition: this process holds the start lock and no healthy server runs.
 */
async function launch(
	workspace: Workspace,
	dataDir: string,
	env: NodeJS.ProcessEnv,
	options: StartServerOptions,
): Promise<StartResult> {
	const workspacePath = workspace.path;
	const token = randomBytes(TOKEN_BYTES).toString("base64url");
	const log = jsonLogger(options.log);
	const startedAt = Date.now();

	const store = await openStore(dataDir);
	let vcs: Awaited<ReturnType<typeof createGitVcs>>;
	let port: number;
	let app: Hono | undefined;
	const server = createServer(
		getRequestListener((request, requestEnv) => {
			if (app === undefined) {
				return new Response("Starting", { status: 503 });
			}
			return app.fetch(request, requestEnv);
		}),
	);

	try {
		vcs = await createGitVcs(workspace, dataDir, env);
		port = await listen(server);
	} catch (error) {
		store.close();
		throw error;
	}

	const bus = createEventBus();
	const review = createReviewService({ store, vcs, bus });
	let watcher: WatcherHandle;
	try {
		watcher = await startWatcher({
			root: workspace.path,
			gitDirs: [workspace.gitDir, workspace.commonDir],
			getIgnoredDirs: () => vcs.ignoredDirs(),
			onChange: () => bus.publish({ type: "disk-changed" }),
		});
	} catch (error) {
		bus.close();
		server.close();
		server.closeAllConnections();
		store.close();
		throw new Error(`Failed to start watcher for "${workspacePath}".`, {
			cause: error,
		});
	}

	const lifecycle = createLifecycle(server, async () => {
		await watcher.close();
		bus.close();
		await removeDescriptor(dataDir, token);
		await recordStop(dataDir, workspacePath, Date.now());
		log("stopped", { workspace: workspacePath });
	});
	void lifecycle.closed.finally(() => {
		store.close();
	});

	app = createApp({
		token,
		port,
		ui:
			EMBEDDED_UI !== null
				? { kind: "embedded", assets: EMBEDDED_UI }
				: { kind: "dir", dir: path.join(import.meta.dirname, "ui") },
		log,
		services: {
			health: () => ({
				workspace: workspacePath,
				version: PACKAGE_VERSION,
				pid: process.pid,
			}),
			shutdown: lifecycle.stop,
			review,
			bus,
		},
	});

	try {
		await writeDescriptor(dataDir, {
			pid: process.pid,
			port,
			token,
			workspace: workspacePath,
			version: PACKAGE_VERSION,
			startedAt,
		});
		await recordStart(dataDir, workspacePath, startedAt);
	} catch (error) {
		await watcher.close().catch(() => undefined);
		bus.close();
		server.close();
		server.closeAllConnections();
		store.close();
		throw new Error(`Failed to record the server in "${dataDir}".`, {
			cause: error,
		});
	}

	const url = tokenUrl(port, token);
	options.log.write(`lcr server for ${workspacePath}\n${url}\n`);
	log("started", { workspace: workspacePath, port, pid: process.pid });
	if (options.openBrowser) {
		openInBrowser(url);
	}
	return {
		alreadyRunning: false,
		url,
		port,
		stop: lifecycle.stop,
		closed: lifecycle.closed,
	};
}

/**
 * Wires graceful shutdown: signal handlers, an idempotent `stop()` and a `closed` promise.
 *
 * `stop()` runs `cleanup` (delete descriptor, record stop) and resolves, then closes the HTTP
 * server on the next tick so an in-flight `control/shutdown` response can still be sent.
 * Connections still open after `SHUTDOWN_GRACE_MS` are cut.
 */
function createLifecycle(
	server: Server,
	cleanup: () => Promise<void>,
): { stop: () => Promise<void>; closed: Promise<void> } {
	const closed = new Promise<void>((resolve) => server.once("close", resolve));
	let stopping: Promise<void> | null = null;

	const onSignal = () => {
		stop().catch((error: unknown) => {
			process.stderr.write(`lcr: shutdown failed: ${String(error)}\n`);
		});
	};

	const stop = (): Promise<void> => {
		if (stopping !== null) {
			return stopping;
		}
		for (const signal of STOP_SIGNALS) {
			process.off(signal, onSignal);
		}
		stopping = cleanup().finally(() => {
			setImmediate(() => {
				server.close();
				server.closeIdleConnections();
				setTimeout(
					() => server.closeAllConnections(),
					SHUTDOWN_GRACE_MS,
				).unref();
			});
		});
		return stopping;
	};

	for (const signal of STOP_SIGNALS) {
		process.on(signal, onSignal);
	}
	return { stop, closed };
}

/**
 * Binds `server` to `127.0.0.1` on a random free port (SEC1, W4).
 *
 * @returns The bound port.
 */
function listen(server: Server): Promise<number> {
	return new Promise((resolve, reject) => {
		server.once("error", (error) =>
			reject(new Error(`Failed to bind ${BIND_HOST}.`, { cause: error })),
		);
		server.listen(0, BIND_HOST, () => {
			resolve((server.address() as AddressInfo).port);
		});
	});
}

/**
 * Builds the tokenised launch URL used for the browser handshake (SEC2).
 */
function tokenUrl(port: number, token: string): string {
	return `http://${BIND_HOST}:${port}/?t=${token}`;
}

/**
 * Builds a logger that writes one JSON object per line to `sink` (DESIGN §5.8).
 */
function jsonLogger(sink: TextSink): LogFn {
	return (event, fields) => {
		sink.write(
			`${JSON.stringify({ time: new Date().toISOString(), event, ...fields })}\n`,
		);
	};
}

/**
 * Opens `url` with the platform's default handler. Failures are ignored, because the URL
 * has already been printed and the user can open it by hand.
 */
function openInBrowser(url: string): void {
	const [command, args] =
		process.platform === "darwin"
			? ["open", [url]]
			: process.platform === "win32"
				? ["cmd", ["/c", "start", "", url]]
				: ["xdg-open", [url]];
	try {
		const child = spawn(command, args, { detached: true, stdio: "ignore" });
		child.on("error", () => undefined);
		child.unref();
	} catch {
		// Ignored: see the function comment.
	}
}
