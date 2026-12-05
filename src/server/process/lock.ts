import { open, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/** File name of the startup lock inside the Workspace data directory (DESIGN §5.7). */
const LOCK_FILENAME = "start.lock";

/** POSIX mode (`0600`) of the lock file (DS4). */
const LOCK_FILE_MODE = 0o600;

/** Age after which a lock is stale even if its pid is alive (pids can be reused). */
const LOCK_STALE_MS = 30_000;

/** How long a start waits for another start to release the lock before giving up. */
const LOCK_WAIT_MS = 20_000;

/** Delay between attempts while another start holds the lock. */
const LOCK_POLL_MS = 50;

/**
 * Takes the Workspace's startup lock, creating `<dataDir>/start.lock` with `O_EXCL` so
 * concurrent `lcr server start` runs are serialised (DESIGN §5.7).
 *
 * While another live process holds the lock, this waits for it. A lock whose pid is dead,
 * whose content is unreadable, or which is older than `LOCK_STALE_MS` is stale and is taken over.
 * Two processes taking over the same stale lock at the same instant can, in a very narrow
 * window, both proceed; the later health check in `startServer` keeps that harmless.
 *
 * Precondition: `dataDir` exists.
 * Side effects: Creates the lock file holding this process's pid; may delete a stale lock.
 *
 * @param dataDir - Absolute path of the Workspace data directory.
 * @returns A function that releases the lock (deletes the file); it never throws.
 * @throws {Error} If the lock stays held by a live process for `LOCK_WAIT_MS`, or the
 *   lock file cannot be created.
 */
export async function acquireStartLock(
	dataDir: string,
): Promise<() => Promise<void>> {
	const lockPath = path.join(dataDir, LOCK_FILENAME);
	const deadline = Date.now() + LOCK_WAIT_MS;

	for (;;) {
		if (await tryCreateLock(lockPath)) {
			return () => rm(lockPath, { force: true }).catch(() => undefined);
		}
		if (await isLockStale(lockPath)) {
			await rm(lockPath, { force: true });
			continue;
		}
		if (Date.now() >= deadline) {
			throw new Error(
				`Another "lcr server start" has held "${lockPath}" for over ${LOCK_WAIT_MS / 1000}s; delete it if no lcr is starting.`,
			);
		}
		await delay(LOCK_POLL_MS);
	}
}

/**
 * Reports whether a process with `pid` currently exists.
 *
 * @param pid - Process id to probe with signal 0 (no signal is delivered).
 * @returns `true` if the process exists (including one owned by another user), else `false`.
 */
export function isProcessAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		// EPERM means the process exists but belongs to someone else.
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/**
 * Tries once to create the lock file exclusively and write this pid into it.
 *
 * @returns `true` if this process now holds the lock, `false` if the file already exists.
 * @throws {Error} For any failure other than the file already existing.
 */
async function tryCreateLock(lockPath: string): Promise<boolean> {
	let handle: Awaited<ReturnType<typeof open>>;
	try {
		handle = await open(lockPath, "wx", LOCK_FILE_MODE);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") {
			return false;
		}
		throw new Error(`Failed to create startup lock "${lockPath}".`, {
			cause: error,
		});
	}
	try {
		await handle.writeFile(String(process.pid));
	} finally {
		await handle.close();
	}
	return true;
}

/**
 * Decides whether an existing lock was left behind by a dead or stuck start.
 * A lock that disappeared in the meantime counts as stale so the caller retries at once.
 */
async function isLockStale(lockPath: string): Promise<boolean> {
	try {
		const [content, info] = await Promise.all([
			readFile(lockPath, "utf8"),
			stat(lockPath),
		]);
		if (Date.now() - info.mtimeMs > LOCK_STALE_MS) {
			return true;
		}
		const pid = Number.parseInt(content, 10);
		// An empty file means the holder is between creating and writing it.
		if (content.length === 0) {
			return false;
		}
		return !Number.isInteger(pid) || !isProcessAlive(pid);
	} catch {
		return true;
	}
}
