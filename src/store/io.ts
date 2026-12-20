import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import {
	type CommentStoreData,
	createEmptyStore,
	parseCommentStore,
	StoreError,
} from "./schema.js";

/**
 * Reads and validates `comments.json` from `storeFile`.
 *
 * Returns an empty store (`{ version: 1, nextId: 1, comments: [] }`) when the file does not
 * exist yet (`ENOENT`). Corrupt or incompatible files always throw and are never overwritten.
 *
 * @param storeFile - Absolute path to `<git-dir>/lcr/comments.json`.
 * @returns Validated `CommentStoreData`.
 * @throws {StoreError} With code `"invalid-store"` on malformed JSON/schema, or `"io-error"` on read failure.
 */
export async function readComments(
	storeFile: string,
): Promise<CommentStoreData> {
	let raw: string;
	try {
		raw = await readFile(storeFile, "utf8");
	} catch (error) {
		if (isEnoentError(error)) {
			return createEmptyStore();
		}
		throw new StoreError(
			"io-error",
			`Failed to read review store "${storeFile}".`,
			{ cause: error },
		);
	}

	return parseCommentStore(raw, storeFile);
}

/**
 * Atomically writes `data` to `storeFile` via a temp file and `rename` in the same directory.
 *
 * Side effects: Creates the parent directory (`<git-dir>/lcr/`) if missing, writes a uniquely
 * named temp file alongside `storeFile`, and renames it over `storeFile`. Cleans up the temp
 * file on best effort if writing or renaming fails.
 *
 * @param storeFile - Absolute path to `<git-dir>/lcr/comments.json`.
 * @param data - Valid `CommentStoreData` to persist.
 * @throws {StoreError} With code `"io-error"` if directory creation, write, or rename fails.
 */
export async function writeComments(
	storeFile: string,
	data: CommentStoreData,
): Promise<void> {
	const dir = path.dirname(storeFile);
	const tempFile = path.join(
		dir,
		`.comments.${process.pid}.${randomUUID()}.tmp`,
	);
	const serialized = `${JSON.stringify(data, null, 2)}\n`;

	try {
		await mkdir(dir, { recursive: true });
		await writeFile(tempFile, serialized, "utf8");
		await rename(tempFile, storeFile);
	} catch (error) {
		await unlink(tempFile).catch(() => undefined);
		throw new StoreError(
			"io-error",
			`Failed to write review store "${storeFile}".`,
			{ cause: error },
		);
	}
}

/**
 * Checks whether an error corresponds to a missing file (`ENOENT`).
 */
function isEnoentError(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		(error as { readonly code?: unknown }).code === "ENOENT"
	);
}
