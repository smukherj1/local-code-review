import {
	type CollapsedReason,
	type FileDiffStatus,
	GENERATED_FILE_PATTERNS,
	LOCKFILE_NAMES,
	type Sha,
} from "../../../shared/index.js";

/** Git tree entry mode for a submodule (gitlink). */
const SUBMODULE_MODE = "160000";

/** Git tree entry mode for a symbolic link. */
const SYMLINK_MODE = "120000";

/** Pattern matching an all-zero placeholder SHA emitted by git for added/deleted entries. */
const ZERO_SHA_PATTERN = /^0+$/;

/** Lookup set of built-in lockfile basenames for O(1) path checks (D4). */
const LOCKFILE_NAME_SET = new Set<string>(LOCKFILE_NAMES);

/** Strict UTF-8 decoder used to distinguish valid UTF-8 text blobs from binary blobs (D4). */
const UTF8_STRICT_DECODER = new TextDecoder("utf-8", {
	fatal: true,
	ignoreBOM: true,
});

/**
 * Metadata for one changed file parsed from `git diff -M --raw -z`.
 */
export type RawDiffEntry = {
	/** Base tree mode (e.g. `"100644"`, `"120000"`, `"160000"`, or `"000000"`). */
	readonly oldMode: string;
	/** Snapshot tree mode (e.g. `"100644"`, `"120000"`, `"160000"`, or `"000000"`). */
	readonly newMode: string;
	/** Base object SHA (all zeros when newly added). */
	readonly oldSha: Sha;
	/** Snapshot object SHA (all zeros when deleted). */
	readonly newSha: Sha;
	/** High-level change classification for the entry. */
	readonly status: FileDiffStatus;
	/** Current workspace-relative path (or Base path for deleted entries). */
	readonly path: string;
	/** Prior Base-side path; present only when `status === "renamed"`. */
	readonly oldPath?: string;
};

/**
 * Result of inspecting a single git blob for UTF-8 validity and line count.
 */
export type BlobInspection = {
	/** `true` when the blob contains NUL bytes or invalid UTF-8 sequences. */
	readonly binary: boolean;
	/** Number of lines in the blob (`0` when `binary` is `true` or blob is empty). */
	readonly lineCount: number;
};

/**
 * Parses `git diff -M --raw -z` output into structured `RawDiffEntry` records.
 *
 * Each record has the form `:<oldMode> <newMode> <oldSha> <newSha> <status>\0<path1>\0[<path2>\0]`.
 *
 * @param output - Raw stdout buffer from `git diff -M --raw -z`.
 * @returns Ordered list of changed file metadata entries.
 */
export function parseRawDiffZ(output: Buffer): RawDiffEntry[] {
	if (output.length === 0) {
		return [];
	}

	const tokens = output.toString("utf8").split("\0");
	const entries: RawDiffEntry[] = [];
	let index = 0;

	while (index < tokens.length) {
		const header = tokens[index];
		if (header === undefined || header.length === 0) {
			index += 1;
			continue;
		}
		if (!header.startsWith(":")) {
			index += 1;
			continue;
		}

		const fields = header.slice(1).split(" ");
		const oldMode = fields[0] ?? "";
		const newMode = fields[1] ?? "";
		const oldSha = fields[2] ?? "";
		const newSha = fields[3] ?? "";
		const statusToken = fields[4] ?? "";
		const isPair = statusToken.startsWith("R") || statusToken.startsWith("C");

		const firstPath = tokens[index + 1] ?? "";
		if (isPair) {
			const secondPath = tokens[index + 2] ?? "";
			entries.push({
				oldMode,
				newMode,
				oldSha,
				newSha,
				status: classifyRawStatus(oldMode, newMode, statusToken),
				path: secondPath,
				oldPath: firstPath,
			});
			index += 3;
		} else {
			entries.push({
				oldMode,
				newMode,
				oldSha,
				newSha,
				status: classifyRawStatus(oldMode, newMode, statusToken),
				path: firstPath,
			});
			index += 2;
		}
	}

	return entries;
}

/**
 * Parses `git diff -M --numstat -z` output and returns the set of current paths reported as binary (`-\t-`).
 *
 * Handles both standard entries (`<add>\t<del>\t<path>\0`) and rename/copy entries
 * (`<add>\t<del>\t\0<oldPath>\0<newPath>\0`).
 *
 * @param output - Raw stdout buffer from `git diff -M --numstat -z`.
 * @returns Set of current workspace-relative paths git classified as binary.
 */
export function parseNumstatBinaryPaths(output: Buffer): Set<string> {
	const binaryPaths = new Set<string>();
	if (output.length === 0) {
		return binaryPaths;
	}

	const tokens = output.toString("utf8").split("\0");
	let index = 0;

	while (index < tokens.length) {
		const token = tokens[index];
		if (token === undefined || token.length === 0) {
			index += 1;
			continue;
		}

		const firstTab = token.indexOf("\t");
		const secondTab = firstTab === -1 ? -1 : token.indexOf("\t", firstTab + 1);
		if (firstTab === -1 || secondTab === -1) {
			index += 1;
			continue;
		}

		const added = token.slice(0, firstTab);
		const deleted = token.slice(firstTab + 1, secondTab);
		const rest = token.slice(secondTab + 1);
		const isBinary = added === "-" && deleted === "-";

		if (rest.length === 0) {
			// Rename/copy entry: followed by `<oldPath>\0<newPath>\0`.
			const newPath = tokens[index + 2] ?? "";
			if (isBinary && newPath.length > 0) {
				binaryPaths.add(newPath);
			}
			index += 3;
		} else {
			if (isBinary) {
				binaryPaths.add(rest);
			}
			index += 1;
		}
	}

	return binaryPaths;
}

/**
 * Classifies a workspace-relative path against the built-in lockfile and generated-file lists (D4).
 *
 * @param filePath - Workspace-relative file path.
 * @returns `"lockfile"`, `"generated"`, or `null` when the path is not collapsed by name/pattern.
 */
export function classifyPathCollapsedReason(
	filePath: string,
): Exclude<CollapsedReason, "large"> | null {
	const slashIndex = filePath.lastIndexOf("/");
	const basename =
		slashIndex === -1 ? filePath : filePath.slice(slashIndex + 1);
	if (LOCKFILE_NAME_SET.has(basename)) {
		return "lockfile";
	}
	for (const pattern of GENERATED_FILE_PATTERNS) {
		if (pattern.test(filePath)) {
			return "generated";
		}
	}
	return null;
}

/**
 * Returns `true` when `sha` is an all-zero placeholder SHA emitted for added or deleted files.
 *
 * @param sha - Object SHA string from git diff metadata.
 */
export function isZeroSha(sha: string): boolean {
	return sha.length === 0 || ZERO_SHA_PATTERN.test(sha);
}

/**
 * Counts NUL-terminated entries in a raw git `-z` stdout buffer without string decoding.
 *
 * @param output - Raw stdout buffer from a git command invoked with `-z`.
 * @returns Number of NUL bytes (entries) in `output`.
 */
export function countNullSeparatedEntries(output: Buffer): number {
	let count = 0;
	for (let i = 0; i < output.length; i += 1) {
		if (output[i] === 0) {
			count += 1;
		}
	}
	return count;
}

/**
 * Returns `true` when `buffer` contains no NUL bytes and decodes cleanly as strict UTF-8 (D4).
 *
 * @param buffer - Raw blob bytes.
 */
export function isStrictUtf8Text(buffer: Buffer): boolean {
	if (buffer.includes(0)) {
		return false;
	}
	try {
		UTF8_STRICT_DECODER.decode(buffer);
		return true;
	} catch {
		return false;
	}
}

/**
 * Counts the number of lines in a raw UTF-8 text buffer.
 *
 * @param buffer - Raw blob bytes.
 * @returns Line count (`0` for an empty buffer).
 */
export function countBufferLines(buffer: Buffer): number {
	if (buffer.length === 0) {
		return 0;
	}
	let newlines = 0;
	for (let i = 0; i < buffer.length; i += 1) {
		if (buffer[i] === 0x0a) {
			newlines += 1;
		}
	}
	return buffer[buffer.length - 1] === 0x0a ? newlines : newlines + 1;
}

/**
 * Counts the number of lines in a decoded string.
 *
 * @param text - Decoded text content.
 * @returns Line count (`0` for an empty string).
 */
export function countTextLines(text: string): number {
	if (text.length === 0) {
		return 0;
	}
	let newlines = 0;
	for (let i = 0; i < text.length; i += 1) {
		if (text.charCodeAt(i) === 0x0a) {
			newlines += 1;
		}
	}
	return text.endsWith("\n") ? newlines : newlines + 1;
}

/**
 * Parses `git cat-file --batch-check=%(objectname) %(objectsize)` output into a SHA-to-byte-size map.
 *
 * @param output - Raw stdout buffer from `git cat-file --batch-check`.
 * @returns Map from object SHA to blob byte size.
 */
export function parseCatFileBatchSizes(output: Buffer): Map<Sha, number> {
	const sizes = new Map<Sha, number>();
	if (output.length === 0) {
		return sizes;
	}
	for (const line of output.toString("utf8").split("\n")) {
		if (line.length === 0) {
			continue;
		}
		const spaceIndex = line.indexOf(" ");
		if (spaceIndex === -1) {
			continue;
		}
		const sha = line.slice(0, spaceIndex);
		const size = Number(line.slice(spaceIndex + 1));
		if (Number.isFinite(size) && size >= 0) {
			sizes.set(sha, size);
		}
	}
	return sizes;
}

/**
 * Parses binary `git cat-file --batch` output directly from raw bytes, checking UTF-8 validity
 * and line counts for every blob in one pass without corrupting binary payloads.
 *
 * @param output - Raw stdout buffer from `git cat-file --batch`.
 * @returns Map from blob SHA to `{ binary, lineCount }`.
 */
export function inspectCatFileBatchBlobs(
	output: Buffer,
): Map<Sha, BlobInspection> {
	const inspections = new Map<Sha, BlobInspection>();
	let offset = 0;

	while (offset < output.length) {
		const newlineIndex = output.indexOf(0x0a, offset);
		if (newlineIndex === -1) {
			break;
		}
		const header = output.subarray(offset, newlineIndex).toString("utf8");
		offset = newlineIndex + 1;

		const parts = header.split(" ");
		const sha = parts[0];
		const sizeToken = parts[2];
		if (sha === undefined || sizeToken === undefined) {
			continue;
		}
		const size = Number(sizeToken);
		if (!Number.isFinite(size) || size < 0) {
			break;
		}

		const content = output.subarray(offset, offset + size);
		// Skip the blob bytes plus the single trailing LF emitted by `git cat-file --batch`.
		offset += size + 1;

		const binary = !isStrictUtf8Text(content);
		const lineCount = binary ? 0 : countBufferLines(content);
		inspections.set(sha, { binary, lineCount });
	}

	return inspections;
}

/**
 * Maps `--raw` entry modes and status letter to `FileDiffStatus`.
 */
function classifyRawStatus(
	oldMode: string,
	newMode: string,
	statusToken: string,
): FileDiffStatus {
	if (oldMode === SUBMODULE_MODE || newMode === SUBMODULE_MODE) {
		return "submodule";
	}
	if (oldMode === SYMLINK_MODE || newMode === SYMLINK_MODE) {
		return "symlink";
	}
	if (statusToken.startsWith("R")) {
		return "renamed";
	}
	if (statusToken === "A") {
		return "added";
	}
	if (statusToken === "D") {
		return "deleted";
	}
	return "modified";
}
