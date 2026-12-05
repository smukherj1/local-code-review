/**
 * Writable text sink, such as `process.stderr`.
 */
export type TextSink = {
	/** Writes `chunk` as-is; no newline is added. */
	write(chunk: string): unknown;
};

/**
 * Settings for starting a server; passed from the CLI to `startServer`.
 */
export type StartServerOptions = {
	/** Directory the command ran in; its Workspace is served (W1). */
	readonly cwd: string;
	/** Whether to open the tokenised URL in the default browser (W2). */
	readonly openBrowser: boolean;
	/** Where the URL and the JSON log lines go (normally stderr). */
	readonly log: TextSink;
	/** Environment used to find `git` and the data directory; defaults to `process.env`. */
	readonly env?: Readonly<Record<string, string | undefined>>;
};

/**
 * Outcome of `startServer`.
 * - `alreadyRunning: true`: A healthy server already serves this Workspace; its URL was
 *   printed and opened (W3). Nothing else was started.
 * - `alreadyRunning: false`: This process now runs the server in the foreground.
 */
export type StartResult =
	| {
			readonly alreadyRunning: true;
			/** Tokenised URL of the running server. */
			readonly url: string;
	  }
	| {
			readonly alreadyRunning: false;
			/** Tokenised URL of the new server. */
			readonly url: string;
			/** TCP port the new server listens on. */
			readonly port: number;
			/** Starts a graceful shutdown and resolves when it is finished. */
			stop(): Promise<void>;
			/** Resolves once the server has fully closed, by any means. */
			readonly closed: Promise<void>;
	  };

/**
 * A healthy server found by `findRunningServer`; the CLI sends API requests to it.
 */
export type ServerHandle = {
	/** Base URL of the server, such as `http://127.0.0.1:43123`. */
	readonly baseUrl: string;
	/** Bearer token for API requests (SEC2). */
	readonly token: string;
	/** Canonical Workspace path the server serves. */
	readonly workspace: string;
	/** lcr version of the server. */
	readonly version: string;
	/** Process id of the server. */
	readonly pid: number;
};

/**
 * Settings for `findRunningServer`.
 */
export type FindServerOptions = {
	/** Whether to fail when the server's version differs from the CLI's; defaults to `true`. */
	readonly checkVersion?: boolean;
	/** Environment used to find `git` and the data directory; defaults to `process.env`. */
	readonly env?: Readonly<Record<string, string | undefined>>;
};
