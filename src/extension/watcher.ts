import { existsSync, type FSWatcher, watch } from "node:fs";
import path from "node:path";

/** Default debounce window (ms) coalescing rapid atomic write/rename events. */
const DEFAULT_DEBOUNCE_MS = 75;

/**
 * Disposable handle returned by `watchStoreDir`.
 */
export type StoreWatcher = {
	/** Closes underlying filesystem watchers and cancels any pending debounce timer. */
	dispose(): void;
};

/**
 * Watches `<git-dir>/lcr/` directly with Node's `fs.watch` so CLI updates sync live (E6).
 *
 * VS Code's built-in file watcher is avoided because it excludes `.git` by default. If
 * `<git-dir>/lcr/` does not exist yet on activation, this watches `<git-dir>` until the `lcr`
 * directory appears, then switches to watching `<git-dir>/lcr/` and invokes `onChange`.
 *
 * @param gitDir - Absolute path to the repository or linked worktree git directory.
 * @param lcrDir - Absolute path to `<git-dir>/lcr`.
 * @param onChange - Debounced callback invoked whenever the store may have changed.
 * @param debounceMs - Optional debounce interval in milliseconds (default: `75`).
 * @returns Disposable handle cleaning up watchers and timers.
 */
export function watchStoreDir(
	gitDir: string,
	lcrDir: string,
	onChange: () => void,
	debounceMs = DEFAULT_DEBOUNCE_MS,
): StoreWatcher {
	const lcrDirName = path.basename(lcrDir);
	let disposed = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let lcrWatcher: FSWatcher | undefined;
	let gitWatcher: FSWatcher | undefined;

	const scheduleChange = (): void => {
		if (disposed) {
			return;
		}
		if (timer !== undefined) {
			clearTimeout(timer);
		}
		timer = setTimeout(() => {
			timer = undefined;
			if (!disposed) {
				onChange();
			}
		}, debounceMs);
	};

	const closeGitWatcher = (): void => {
		gitWatcher?.close();
		gitWatcher = undefined;
	};

	const closeLcrWatcher = (): void => {
		lcrWatcher?.close();
		lcrWatcher = undefined;
	};

	const attachLcrWatcher = (): boolean => {
		if (disposed || !existsSync(lcrDir)) {
			return false;
		}
		closeLcrWatcher();
		try {
			lcrWatcher = watch(lcrDir, { persistent: false }, (_event, filename) => {
				if (filename === null || filename === "comments.json") {
					scheduleChange();
				}
			});
			lcrWatcher.on("error", () => {
				closeLcrWatcher();
				attachGitWatcher();
			});
			closeGitWatcher();
			return true;
		} catch {
			return false;
		}
	};

	const attachGitWatcher = (): void => {
		if (disposed || gitWatcher !== undefined) {
			return;
		}
		try {
			gitWatcher = watch(gitDir, { persistent: false }, (_event, filename) => {
				if (filename !== null && filename !== lcrDirName) {
					return;
				}
				if (attachLcrWatcher()) {
					scheduleChange();
				}
			});
			gitWatcher.on("error", () => {
				closeGitWatcher();
			});
		} catch {
			// Leave disposed cleanly if gitDir itself disappears.
			closeGitWatcher();
		}
	};

	if (!attachLcrWatcher()) {
		attachGitWatcher();
	}

	return {
		dispose() {
			disposed = true;
			if (timer !== undefined) {
				clearTimeout(timer);
				timer = undefined;
			}
			closeLcrWatcher();
			closeGitWatcher();
		},
	};
}
