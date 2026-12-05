import path from "node:path";
import { type FSWatcher, watch } from "chokidar";

/** Default minimum interval (ms) between `onChange` notifications (DESIGN §5.5). */
export const DEFAULT_WATCH_INTERVAL_MS = 250;

/** Filename whose modifications trigger refreshing git's ignored directory list. */
const GITIGNORE_BASENAME = ".gitignore";

/** Git directory name skipped by the Workspace watcher (handled separately by git watchers). */
const GIT_METADATA_DIR_NAME = ".git";

/** Specific files watched directly inside each git metadata directory (DESIGN §5.5). */
const WATCHED_GIT_FILES = new Set(["HEAD", "index"]);

/** Subdirectory watched recursively inside each git metadata directory (DESIGN §5.5). */
const WATCHED_GIT_REFS_DIR = "refs";

/**
 * Configuration for `startWatcher`.
 */
export type StartWatcherOptions = {
	/** Canonical absolute path of the Workspace root directory to watch. */
	readonly root: string;
	/**
	 * Canonical absolute git metadata directories to watch (typically `[workspace.gitDir, workspace.commonDir]`).
	 * Deduplicated internally; only `HEAD`, `index`, and `refs/` are watched in each directory.
	 */
	readonly gitDirs: readonly string[];
	/**
	 * Returns git-ignored directory paths (workspace-relative or absolute) to skip descending into.
	 * Called once before starting the Workspace watcher and refreshed whenever a `.gitignore` changes.
	 */
	readonly getIgnoredDirs: () => Promise<readonly string[]>;
	/** Callback invoked (throttled to at most once per `intervalMs`) when a watched path changes. */
	readonly onChange: () => void;
	/** Minimum interval in milliseconds between `onChange` invocations; defaults to `DEFAULT_WATCH_INTERVAL_MS`. */
	readonly intervalMs?: number;
};

/**
 * Handle to a running filesystem watcher returned by `startWatcher`.
 */
export type WatcherHandle = {
	/** Stops all underlying chokidar watchers and cancels any pending throttle timer. */
	readonly close: () => Promise<void>;
};

/**
 * Starts chokidar v4 watchers on the Workspace working tree and its git metadata directories,
 * invoking `options.onChange` at most once per `intervalMs` (DESIGN §5.5).
 *
 * - The Workspace watcher skips `.git`, any git metadata dir inside `root`, and all directories
 *   returned by `options.getIgnoredDirs()`, so it never descends into `node_modules` or build trees.
 * - When a `.gitignore` file changes, `options.getIgnoredDirs()` is re-queried and the Workspace
 *   watcher is restarted if the ignored directory set changed.
 * - Each unique git directory watches only `HEAD`, `index`, and `refs/` (never `objects/`).
 *
 * Side effects: registers OS filesystem watches via chokidar and schedules throttle timers.
 *
 * @param options - Workspace root, git directories, ignored-dir callback, change callback, and throttle interval.
 * @returns Handle with an idempotent `close()` method.
 * @throws {Error} If `intervalMs` is negative or non-finite, or if initial `getIgnoredDirs()` fails.
 */
export async function startWatcher(
	options: StartWatcherOptions,
): Promise<WatcherHandle> {
	const intervalMs = options.intervalMs ?? DEFAULT_WATCH_INTERVAL_MS;
	if (!Number.isFinite(intervalMs) || intervalMs < 0) {
		throw new RangeError(
			`Watcher intervalMs must be a finite non-negative number, got ${intervalMs}.`,
		);
	}

	const normalizedRoot = path.resolve(options.root);
	const uniqueGitDirs = deduplicatePaths(options.gitDirs);
	let closed = false;

	const throttle = createLeadingTrailingThrottle(options.onChange, intervalMs);

	let ignoredDirPaths = resolveIgnoredDirSet(
		normalizedRoot,
		await options.getIgnoredDirs(),
	);
	let refreshChain: Promise<void> = Promise.resolve();

	const handleWorkspaceEvent = (
		_eventName: string,
		changedPath: string,
	): void => {
		if (closed) {
			return;
		}
		throttle.trigger();
		if (path.basename(changedPath) === GITIGNORE_BASENAME) {
			refreshChain = refreshChain
				.then(() => refreshIgnoredDirs())
				.catch(() => undefined);
		}
	};

	const handleGitEvent = (): void => {
		if (closed) {
			return;
		}
		throttle.trigger();
	};

	let workspaceWatcher = await openWorkspaceWatcher(
		normalizedRoot,
		uniqueGitDirs,
		ignoredDirPaths,
		handleWorkspaceEvent,
	);

	let gitWatchers: FSWatcher[] = [];
	try {
		gitWatchers = await Promise.all(
			uniqueGitDirs.map((gitDir) => openGitDirWatcher(gitDir, handleGitEvent)),
		);
	} catch (error) {
		await workspaceWatcher.close().catch(() => undefined);
		throw new Error(
			`Failed to start git directory watchers for "${normalizedRoot}".`,
			{ cause: error },
		);
	}

	const refreshIgnoredDirs = async (): Promise<void> => {
		if (closed) {
			return;
		}
		const nextDirs = resolveIgnoredDirSet(
			normalizedRoot,
			await options.getIgnoredDirs(),
		);
		if (closed || setsEqual(ignoredDirPaths, nextDirs)) {
			return;
		}
		ignoredDirPaths = nextDirs;
		const previousWatcher = workspaceWatcher;
		const replacement = await openWorkspaceWatcher(
			normalizedRoot,
			uniqueGitDirs,
			ignoredDirPaths,
			handleWorkspaceEvent,
		);
		if (closed) {
			await replacement.close().catch(() => undefined);
			return;
		}
		workspaceWatcher = replacement;
		await previousWatcher.close().catch(() => undefined);
	};

	let closePromise: Promise<void> | null = null;
	const close = (): Promise<void> => {
		if (closePromise !== null) {
			return closePromise;
		}
		closed = true;
		throttle.cancel();
		closePromise = refreshChain
			.catch(() => undefined)
			.then(async () => {
				const watchers = [workspaceWatcher, ...gitWatchers];
				await Promise.all(
					watchers.map((watcher) => watcher.close().catch(() => undefined)),
				);
			});
		return closePromise;
	};

	return { close };
}

/**
 * Opens a chokidar watcher on `root` that skips `.git`, `gitDirs`, and `ignoredDirs`,
 * and resolves once chokidar emits `"ready"`.
 */
async function openWorkspaceWatcher(
	root: string,
	gitDirs: readonly string[],
	ignoredDirs: ReadonlySet<string>,
	onEvent: (eventName: string, changedPath: string) => void,
): Promise<FSWatcher> {
	const skippedRoots = new Set<string>([
		path.join(root, GIT_METADATA_DIR_NAME),
		...gitDirs,
		...ignoredDirs,
	]);

	const watcher = watch(root, {
		ignoreInitial: true,
		persistent: false,
		followSymlinks: false,
		ignorePermissionErrors: true,
		ignored: (candidatePath) => {
			const normalized = path.resolve(candidatePath);
			return isInsideAnyDir(normalized, skippedRoots);
		},
	});

	watcher.on("all", onEvent);
	watcher.on("error", () => undefined);
	await waitForWatcherReady(watcher, `workspace "${root}"`);
	return watcher;
}

/**
 * Opens a chokidar watcher on a single git metadata directory that observes only
 * `HEAD`, `index`, and `refs/**` (never `objects/` or lock files).
 */
async function openGitDirWatcher(
	gitDir: string,
	onEvent: () => void,
): Promise<FSWatcher> {
	const refsDir = path.join(gitDir, WATCHED_GIT_REFS_DIR);

	const watcher = watch(gitDir, {
		ignoreInitial: true,
		persistent: false,
		followSymlinks: false,
		ignorePermissionErrors: true,
		ignored: (candidatePath) => {
			const normalized = path.resolve(candidatePath);
			if (normalized === gitDir) {
				return false;
			}
			if (
				normalized === refsDir ||
				normalized.startsWith(`${refsDir}${path.sep}`)
			) {
				return false;
			}
			if (path.dirname(normalized) === gitDir) {
				return !WATCHED_GIT_FILES.has(path.basename(normalized));
			}
			return true;
		},
	});

	watcher.on("all", onEvent);
	watcher.on("error", () => undefined);
	await waitForWatcherReady(watcher, `git dir "${gitDir}"`);
	return watcher;
}

/**
 * Waits for a chokidar watcher to finish its initial scan (`"ready"`).
 */
function waitForWatcherReady(watcher: FSWatcher, label: string): Promise<void> {
	return new Promise((resolve, reject) => {
		const onReady = () => {
			watcher.off("error", onError);
			resolve();
		};
		const onError = (error: unknown) => {
			watcher.off("ready", onReady);
			reject(
				new Error(`Watcher failed while initializing ${label}.`, {
					cause: error,
				}),
			);
		};
		watcher.once("ready", onReady);
		watcher.once("error", onError);
	});
}

/**
 * Creates a leading-plus-trailing throttle that invokes `callback` at most once per `intervalMs`.
 */
function createLeadingTrailingThrottle(
	callback: () => void,
	intervalMs: number,
): { readonly trigger: () => void; readonly cancel: () => void } {
	let lastEmittedAt = -Infinity;
	let timer: NodeJS.Timeout | null = null;
	let trailingPending = false;
	let cancelled = false;

	const emit = (): void => {
		lastEmittedAt = Date.now();
		trailingPending = false;
		callback();
	};

	const trigger = (): void => {
		if (cancelled) {
			return;
		}
		if (intervalMs === 0) {
			emit();
			return;
		}
		const elapsed = Date.now() - lastEmittedAt;
		if (elapsed >= intervalMs && timer === null) {
			emit();
			return;
		}
		trailingPending = true;
		if (timer === null) {
			const remaining = Math.max(0, intervalMs - elapsed);
			timer = setTimeout(() => {
				timer = null;
				if (!cancelled && trailingPending) {
					emit();
				}
			}, remaining);
			timer.unref();
		}
	};

	const cancel = (): void => {
		cancelled = true;
		trailingPending = false;
		if (timer !== null) {
			clearTimeout(timer);
			timer = null;
		}
	};

	return { trigger, cancel };
}

/**
 * Resolves workspace-relative or absolute directory entries into a deduplicated set of normalized paths.
 */
function resolveIgnoredDirSet(
	root: string,
	dirs: readonly string[],
): ReadonlySet<string> {
	const resolved = new Set<string>();
	for (const dir of dirs) {
		if (dir.length === 0) {
			continue;
		}
		resolved.add(path.resolve(root, dir));
	}
	return resolved;
}

/**
 * Deduplicates and normalizes a list of filesystem paths while preserving order.
 */
function deduplicatePaths(paths: readonly string[]): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const entry of paths) {
		const normalized = path.resolve(entry);
		if (!seen.has(normalized)) {
			seen.add(normalized);
			result.push(normalized);
		}
	}
	return result;
}

/**
 * Checks whether `candidate` equals or lies inside any directory in `dirs`.
 */
function isInsideAnyDir(candidate: string, dirs: ReadonlySet<string>): boolean {
	for (const dir of dirs) {
		if (candidate === dir || candidate.startsWith(`${dir}${path.sep}`)) {
			return true;
		}
	}
	return false;
}

/**
 * Returns `true` when two string sets contain the exact same elements.
 */
function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
	if (a.size !== b.size) {
		return false;
	}
	for (const value of a) {
		if (!b.has(value)) {
			return false;
		}
	}
	return true;
}
