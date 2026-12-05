import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { ServerDescriptor } from "../../shared/index.js";

/** File name of the server descriptor inside the Workspace data directory (DESIGN §5.7). */
const DESCRIPTOR_FILENAME = "server.json";

/** File name of the Workspace metadata record inside the data directory (DS3). */
const WORKSPACE_META_FILENAME = "workspace.json";

/** POSIX mode (`0700`) of the Workspace data directory (DS4). */
const DATA_DIR_MODE = 0o700;

/** POSIX mode (`0600`) of descriptor and metadata files (DS4). */
const PRIVATE_FILE_MODE = 0o600;

/**
 * Contents of `<data>/workspace.json`, kept so orphaned data folders can be inspected by hand (DS3).
 */
type WorkspaceMeta = {
	/** Canonical path of the Workspace this data folder belongs to. */
	readonly workspace: string;
	/** Time of the last server start, in milliseconds since the Unix epoch. */
	readonly lastStartedAt: number;
	/** Time of the last graceful server stop, in milliseconds since the Unix epoch. */
	readonly lastStoppedAt?: number;
};

/**
 * Creates the Workspace data directory with mode `0700` if it does not exist yet (DS4).
 *
 * @param dataDir - Absolute path of the Workspace data directory.
 * @throws {Error} If the directory cannot be created.
 */
export async function ensureDataDir(dataDir: string): Promise<void> {
	try {
		await mkdir(dataDir, { recursive: true, mode: DATA_DIR_MODE });
	} catch (error) {
		throw new Error(`Failed to create data directory "${dataDir}".`, {
			cause: error,
		});
	}
}

/**
 * Reads and validates `<dataDir>/server.json`.
 *
 * @param dataDir - Absolute path of the Workspace data directory.
 * @returns The descriptor, or `null` if the file is missing, unreadable or malformed
 *   (a malformed descriptor is treated as stale and is later taken over).
 */
export async function readDescriptor(
	dataDir: string,
): Promise<ServerDescriptor | null> {
	const raw = await readJsonFile(path.join(dataDir, DESCRIPTOR_FILENAME));
	const parsed = ServerDescriptor.safeParse(raw);
	return parsed.success ? parsed.data : null;
}

/**
 * Atomically writes `<dataDir>/server.json` with mode `0600` (DS4).
 *
 * @param dataDir - Absolute path of the Workspace data directory.
 * @param descriptor - Descriptor of the server that is now listening.
 * @throws {Error} If writing or renaming the file fails.
 */
export async function writeDescriptor(
	dataDir: string,
	descriptor: ServerDescriptor,
): Promise<void> {
	await writeJsonAtomic(path.join(dataDir, DESCRIPTOR_FILENAME), descriptor);
}

/**
 * Deletes `<dataDir>/server.json`, but only if it still belongs to the server with `token`.
 * A newer server that took over the Workspace keeps its descriptor.
 *
 * @param dataDir - Absolute path of the Workspace data directory.
 * @param token - Token of the server that is shutting down.
 * @throws {Error} If the file exists, belongs to this server and cannot be deleted.
 */
export async function removeDescriptor(
	dataDir: string,
	token: string,
): Promise<void> {
	const current = await readDescriptor(dataDir);
	if (current === null || current.token !== token) {
		return;
	}
	try {
		await rm(path.join(dataDir, DESCRIPTOR_FILENAME), { force: true });
	} catch (error) {
		throw new Error(`Failed to delete server descriptor in "${dataDir}".`, {
			cause: error,
		});
	}
}

/**
 * Atomically records a server start in `<dataDir>/workspace.json` (DS3), dropping any
 * earlier `lastStoppedAt` because the new run has not stopped yet.
 *
 * @param dataDir - Absolute path of the Workspace data directory.
 * @param workspace - Canonical Workspace path.
 * @param startedAt - Start time in milliseconds since the Unix epoch.
 * @throws {Error} If writing the file fails.
 */
export async function recordStart(
	dataDir: string,
	workspace: string,
	startedAt: number,
): Promise<void> {
	const meta: WorkspaceMeta = { workspace, lastStartedAt: startedAt };
	await writeJsonAtomic(path.join(dataDir, WORKSPACE_META_FILENAME), meta);
}

/**
 * Atomically sets `lastStoppedAt` in `<dataDir>/workspace.json`, keeping the other fields.
 *
 * @param dataDir - Absolute path of the Workspace data directory.
 * @param workspace - Canonical Workspace path, used if the file is missing or malformed.
 * @param stoppedAt - Stop time in milliseconds since the Unix epoch.
 * @throws {Error} If writing the file fails.
 */
export async function recordStop(
	dataDir: string,
	workspace: string,
	stoppedAt: number,
): Promise<void> {
	const filePath = path.join(dataDir, WORKSPACE_META_FILENAME);
	const previous = (await readJsonFile(filePath)) as Partial<WorkspaceMeta>;
	const meta: WorkspaceMeta = {
		workspace,
		lastStartedAt:
			typeof previous?.lastStartedAt === "number"
				? previous.lastStartedAt
				: stoppedAt,
		lastStoppedAt: stoppedAt,
	};
	await writeJsonAtomic(filePath, meta);
}

/**
 * Reads a JSON file, returning `null` if it is missing, unreadable or not valid JSON.
 */
async function readJsonFile(filePath: string): Promise<unknown> {
	try {
		return JSON.parse(await readFile(filePath, "utf8"));
	} catch {
		return null;
	}
}

/**
 * Writes `value` as JSON to a uniquely named temp file with mode `0600`, then renames it
 * over `filePath`, so readers never see a half-written file.
 */
async function writeJsonAtomic(
	filePath: string,
	value: unknown,
): Promise<void> {
	const tempPath = `${filePath}.${randomBytes(6).toString("hex")}.tmp`;
	try {
		await writeFile(tempPath, `${JSON.stringify(value, null, "\t")}\n`, {
			mode: PRIVATE_FILE_MODE,
			flag: "wx",
		});
		await rename(tempPath, filePath);
	} catch (error) {
		await rm(tempPath, { force: true });
		throw new Error(`Failed to write "${filePath}".`, { cause: error });
	}
}
