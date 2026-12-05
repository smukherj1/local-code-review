import {
	ANCHOR_CONTEXT_LINES,
	type Anchor,
	type Relocation,
} from "../../shared/index.js";

export { ANCHOR_CONTEXT_LINES, type Relocation };

/**
 * Snapshot tree state used as input to pure anchor relocation (T3–T5).
 */
export type AnchorSource = {
	/**
	 * Git rename map from pinned Base path to current working-tree path for this sync.
	 */
	readonly renames: ReadonlyMap<string, string>;
	/**
	 * Working-tree file contents keyed by current workspace-relative path, or `null`
	 * when the file is missing or binary.
	 */
	readonly files: ReadonlyMap<string, string | null>;
	/**
	 * Whether the pinned Base tree is still reachable in git (`false` when pruned by `git gc`).
	 */
	readonly baseAvailable: boolean;
};

/**
 * Relocates Line Thread anchors against the current sync's rename map and file contents (T3–T5).
 *
 * Pure function with no side effects; returns one `Relocation` per input `Anchor` in the
 * same order.
 *
 * Precondition: Each anchor's `start`, `end`, `curStart`, and `curEnd` are 1-based inclusive
 * line numbers, and `snapshot` holds the exact lines `start..end` captured at creation.
 *
 * @param anchors - Stored Line Thread anchors to relocate.
 * @param source - Current sync's renames, working-tree file contents, and Base availability.
 * @returns One `Relocation` per input anchor with updated `curPath`, `curStart`, `curEnd`,
 *   and `outdated` status.
 */
export function relocateAnchors(
	anchors: readonly Anchor[],
	source: AnchorSource,
): Relocation[] {
	// Cache split lines per target file path across multiple anchors in the same batch.
	const linesCache = new Map<string, readonly string[]>();
	return anchors.map((anchor) =>
		relocateSingleAnchor(anchor, source, linesCache),
	);
}

/**
 * Relocates a single Line Thread anchor against `source`.
 */
function relocateSingleAnchor(
	anchor: Anchor,
	source: AnchorSource,
	linesCache: Map<string, readonly string[]>,
): Relocation {
	// Base-side anchors never move because Base is pinned; only Base pruning marks them Outdated.
	if (anchor.side === "base") {
		return {
			threadId: anchor.threadId,
			curPath: anchor.path,
			curStart: anchor.start,
			curEnd: anchor.end,
			outdated: !source.baseAvailable,
		};
	}

	// Guard against malformed anchors with an empty snapshot.
	if (anchor.snapshot.length === 0) {
		return outdatedAtLastPosition(anchor);
	}

	const targetPath = resolveWorkTargetPath(anchor, source);
	if (targetPath === null) {
		return outdatedAtLastPosition(anchor);
	}

	const fileLines = getCachedFileLines(targetPath, source.files, linesCache);
	if (fileLines === null) {
		return outdatedAtLastPosition(anchor);
	}

	const normalizedSnapshot = anchor.snapshot.map(stripTrailingCarriageReturn);
	const matches = findExactMatches(fileLines, normalizedSnapshot);
	const firstMatch = matches[0];
	if (firstMatch === undefined) {
		return outdatedAtLastPosition(anchor);
	}

	const chosenIndex =
		matches.length === 1
			? firstMatch
			: pickBestMatch(
					matches,
					firstMatch,
					fileLines,
					anchor,
					normalizedSnapshot.length,
				);

	return {
		threadId: anchor.threadId,
		curPath: targetPath,
		curStart: chosenIndex + 1,
		curEnd: chosenIndex + normalizedSnapshot.length,
		outdated: false,
	};
}

/**
 * Preserves the anchor's last known position while flagging it Outdated (T5).
 */
function outdatedAtLastPosition(anchor: Anchor): Relocation {
	return {
		threadId: anchor.threadId,
		curPath: anchor.curPath,
		curStart: anchor.curStart,
		curEnd: anchor.curEnd,
		outdated: true,
	};
}

/**
 * Resolves which working-tree path to search for a working-tree anchor.
 *
 * Follows `basePath` through git's `renames` map so chained renames (`a -> b -> c`)
 * resolve cleanly. Brand-new files (`basePath === null`) do not exist in Base, so git
 * cannot report renames for them and only `anchor.path` is checked.
 */
function resolveWorkTargetPath(
	anchor: Anchor,
	source: AnchorSource,
): string | null {
	if (anchor.basePath === null) {
		return hasTextContent(source.files, anchor.path) ? anchor.path : null;
	}

	const renamed = source.renames.get(anchor.basePath);
	if (renamed !== undefined) {
		return hasTextContent(source.files, renamed) ? renamed : null;
	}

	// Covers unchanged paths and reverted renames (a -> b -> a) where no rename is reported.
	if (hasTextContent(source.files, anchor.basePath)) {
		return anchor.basePath;
	}

	// Fall back to last known or original path in case heavy edits broke rename detection.
	if (hasTextContent(source.files, anchor.curPath)) {
		return anchor.curPath;
	}
	if (hasTextContent(source.files, anchor.path)) {
		return anchor.path;
	}

	return null;
}

/**
 * Reports whether `files` holds non-null text content for `path`.
 */
function hasTextContent(
	files: ReadonlyMap<string, string | null>,
	path: string,
): boolean {
	const content = files.get(path);
	return content !== undefined && content !== null;
}

/**
 * Returns split, CRLF-normalized lines for `path`, memoized per `relocateAnchors` call.
 */
function getCachedFileLines(
	path: string,
	files: ReadonlyMap<string, string | null>,
	linesCache: Map<string, readonly string[]>,
): readonly string[] | null {
	const cached = linesCache.get(path);
	if (cached !== undefined) {
		return cached;
	}

	const content = files.get(path);
	if (content === undefined || content === null) {
		return null;
	}

	const lines = splitLines(content);
	linesCache.set(path, lines);
	return lines;
}

/**
 * Splits file text into lines while ignoring CRLF and a single trailing newline.
 */
function splitLines(content: string): readonly string[] {
	// A 0-byte file has zero lines, preventing a blank-line snapshot [""] from matching it.
	if (content.length === 0) {
		return [];
	}

	const normalized = content.replaceAll("\r\n", "\n");
	const withoutTrailingNewline = normalized.endsWith("\n")
		? normalized.slice(0, -1)
		: normalized;
	return withoutTrailingNewline.split("\n");
}

/**
 * Removes a trailing `\r` from a single line so CRLF-captured snapshots match LF files.
 */
function stripTrailingCarriageReturn(line: string): string {
	return line.endsWith("\r") ? line.slice(0, -1) : line;
}

/**
 * Returns all 0-based start indices in `fileLines` where `snapshot` matches contiguously.
 */
function findExactMatches(
	fileLines: readonly string[],
	snapshot: readonly string[],
): number[] {
	const matches: number[] = [];
	const maxStart = fileLines.length - snapshot.length;
	for (let startIndex = 0; startIndex <= maxStart; startIndex++) {
		if (matchesAt(fileLines, startIndex, snapshot)) {
			matches.push(startIndex);
		}
	}
	return matches;
}

/**
 * Checks whether `snapshot` matches `fileLines` starting at 0-based `startIndex`.
 */
function matchesAt(
	fileLines: readonly string[],
	startIndex: number,
	snapshot: readonly string[],
): boolean {
	for (let offset = 0; offset < snapshot.length; offset++) {
		if (fileLines[startIndex + offset] !== snapshot[offset]) {
			return false;
		}
	}
	return true;
}

/**
 * Chooses the best candidate index from multiple exact snapshot matches by maximizing
 * matching surrounding context lines, then minimizing distance to `anchor.curStart`.
 */
function pickBestMatch(
	matches: readonly number[],
	firstMatch: number,
	fileLines: readonly string[],
	anchor: Anchor,
	snapshotLength: number,
): number {
	const contextBefore = anchor.contextBefore.map(stripTrailingCarriageReturn);
	const contextAfter = anchor.contextAfter.map(stripTrailingCarriageReturn);

	let bestIndex = firstMatch;
	let bestScore = -1;
	let bestDistance = Number.POSITIVE_INFINITY;

	for (const candidateIndex of matches) {
		const score = scoreContextMatch(
			fileLines,
			candidateIndex,
			snapshotLength,
			contextBefore,
			contextAfter,
		);
		const distance = Math.abs(candidateIndex + 1 - anchor.curStart);

		if (score > bestScore || (score === bestScore && distance < bestDistance)) {
			bestIndex = candidateIndex;
			bestScore = score;
			bestDistance = distance;
		}
	}

	return bestIndex;
}

/**
 * Counts how many aligned lines of `contextBefore` and `contextAfter` match around `startIndex`.
 */
function scoreContextMatch(
	fileLines: readonly string[],
	startIndex: number,
	snapshotLength: number,
	contextBefore: readonly string[],
	contextAfter: readonly string[],
): number {
	let score = 0;

	const beforeLen = contextBefore.length;
	for (let offset = 1; offset <= beforeLen; offset++) {
		const fileIndex = startIndex - offset;
		if (fileIndex < 0) {
			break;
		}
		if (fileLines[fileIndex] === contextBefore[beforeLen - offset]) {
			score += 1;
		}
	}

	for (let offset = 0; offset < contextAfter.length; offset++) {
		const fileIndex = startIndex + snapshotLength + offset;
		if (fileIndex >= fileLines.length) {
			break;
		}
		if (fileLines[fileIndex] === contextAfter[offset]) {
			score += 1;
		}
	}

	return score;
}
