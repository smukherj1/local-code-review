import type { DiffLine, FileDiff, Hunk, Side } from "../../shared/index.js";
import type { LineSelection } from "./LineGutter.js";

/** Supported diff presentation layouts (D3). */
export type DiffLayout = "unified" | "split";

/** Descriptor for an unchanged workspace file opened in `<DiffView>` (T2). */
export type UnchangedFileEntry = {
	/** Workspace-relative path of the unchanged file. */
	readonly path: string;
	/** Discriminator distinguishing an unchanged file from a `FileDiff`. */
	readonly status: "unchanged";
};

/** Input file union accepted by `<DiffView>`: either a changed `FileDiff` or an unchanged file. */
export type DiffViewFile = FileDiff | UnchangedFileEntry;

/** Diff line paired with its 0-based index in the flattened code array for syntax highlighting. */
export type IndexedDiffLine = {
	/** 0-based index into the flattened code lines array used for Shiki token lookup. */
	readonly codeIndex: number;
	/** Underlying unified diff line. */
	readonly line: DiffLine;
};

/** Side-by-side pair of Base (`left`) and working-tree (`right`) lines for split layout. */
export type SplitLinePair = {
	/** Base-side line (`context` or `del`), or `null` when this row is a pure addition. */
	readonly left: IndexedDiffLine | null;
	/** Working-tree-side line (`context` or `add`), or `null` when this row is a pure deletion. */
	readonly right: IndexedDiffLine | null;
};

/**
 * Splits a full file's UTF-8 text into 1-based-indexable lines without trailing line terminators,
 * matching git's line-counting conventions.
 *
 * @param text - Full file text returned by `GET ui/file`.
 * @returns Array of lines (empty for an empty string).
 */
export function splitFileLines(text: string): string[] {
	if (text.length === 0) {
		return [];
	}
	const normalized = text.replace(/\r\n/g, "\n");
	const lines = normalized.split("\n");
	if (lines.length > 0 && lines[lines.length - 1] === "") {
		lines.pop();
	}
	return lines;
}

/**
 * Builds a single synthetic `Hunk` containing every line of an unchanged file as `"context"` lines
 * so unchanged files share the exact same rendering, selection, and anchoring code paths (T2).
 *
 * @param lines - Lines of the unchanged file from `splitFileLines`.
 * @returns A single `Hunk` covering lines `1..lines.length`, or an empty array for an empty file.
 */
export function buildUnchangedHunks(lines: readonly string[]): Hunk[] {
	if (lines.length === 0) {
		return [];
	}
	const diffLines: DiffLine[] = lines.map((text, idx) => ({
		kind: "context",
		oldNo: idx + 1,
		newNo: idx + 1,
		text,
	}));
	return [
		{
			oldStart: 1,
			oldLines: lines.length,
			newStart: 1,
			newLines: lines.length,
			header: "",
			lines: diffLines,
		},
	];
}

/**
 * Descriptor of an expandable gap between hunks (or at the start/end of a file).
 */
export type ContextGap = {
	/** Stable gap identifier (`"before"`, `"between:<hunkIndex>"`, or `"after"`). */
	readonly id: string;
	/** 1-based start line in Base for this gap. */
	readonly oldStart: number;
	/** 1-based start line in the working tree for this gap. */
	readonly newStart: number;
	/** Number of hidden lines in this gap, or `null` when unknown before the full file loads. */
	readonly count: number | null;
	/** Human-readable button label for expanding this gap. */
	readonly label: string;
};

/**
 * One contiguous block of diff lines in display order, optionally preceded by an unexpanded gap
 * or a unified hunk header.
 */
export type DisplayBlock =
	| {
			/** Expandable gap placeholder row. */
			readonly kind: "gap";
			/** Gap metadata. */
			readonly gap: ContextGap;
	  }
	| {
			/** Unified hunk header row (`@@ ... @@`). */
			readonly kind: "hunk-header";
			/** Stable key for React reconciliation. */
			readonly key: string;
			/** Formatted hunk header text. */
			readonly text: string;
	  }
	| {
			/** Contiguous sequence of diff lines (from a hunk or an expanded gap). */
			readonly kind: "lines";
			/** Stable prefix key for rows in this block. */
			readonly keyPrefix: string;
			/** Ordered lines with their global `codeIndex`. */
			readonly lines: readonly IndexedDiffLine[];
	  };

/**
 * Builds the sequence of display blocks (gaps, hunk headers, and indexed lines) for a file,
 * splicing in full-file context lines for every gap id present in `expandedGaps`.
 *
 * @param hunks - Base hunks from the diff (or synthetic unchanged-file hunk).
 * @param expandedGaps - Set of gap ids the Reviewer has clicked to expand.
 * @param fullLines - Full file lines from `useFile`, or `null` if not yet loaded.
 * @param options - Flags controlling whether hunk headers and gap controls are emitted.
 * @returns Display blocks, flattened `diffLines` array, and joined `codeText` for Shiki.
 */
export function buildDisplayBlocks(
	hunks: readonly Hunk[],
	expandedGaps: ReadonlySet<string>,
	fullLines: readonly string[] | null,
	options: {
		readonly isUnchanged: boolean;
		readonly isDeleted: boolean;
		readonly canExpand: boolean;
	},
): {
	readonly blocks: DisplayBlock[];
	readonly diffLines: DiffLine[];
	readonly codeText: string;
	readonly effectiveHunks: Hunk[];
} {
	const blocks: DisplayBlock[] = [];
	const diffLines: DiffLine[] = [];
	const codeLines: string[] = [];
	const effectiveHunks: Hunk[] = [];

	const pushLines = (keyPrefix: string, lines: readonly DiffLine[]): void => {
		if (lines.length === 0) {
			return;
		}
		const indexed: IndexedDiffLine[] = [];
		for (const line of lines) {
			const codeIndex = diffLines.length;
			diffLines.push(line);
			codeLines.push(line.text);
			indexed.push({ codeIndex, line });
		}
		blocks.push({ kind: "lines", keyPrefix, lines: indexed });
	};

	if (hunks.length === 0) {
		return { blocks, diffLines, codeText: "", effectiveHunks };
	}

	if (options.isUnchanged) {
		for (let i = 0; i < hunks.length; i += 1) {
			const hunk = hunks[i];
			if (hunk === undefined) {
				continue;
			}
			pushLines(`unchanged-${i}`, hunk.lines);
			effectiveHunks.push(hunk);
		}
		return {
			blocks,
			diffLines,
			codeText: codeLines.join("\n"),
			effectiveHunks,
		};
	}

	const firstHunk = hunks[0];
	if (
		firstHunk !== undefined &&
		options.canExpand &&
		firstHunk.oldStart > 1 &&
		firstHunk.newStart > 1
	) {
		const beforeCount = options.isDeleted
			? firstHunk.oldStart - 1
			: firstHunk.newStart - 1;
		const beforeId = "before";
		if (expandedGaps.has(beforeId) && fullLines !== null) {
			const expanded = sliceContextLines(
				fullLines,
				1,
				1,
				beforeCount,
				options.isDeleted,
			);
			pushLines("gap-before", expanded);
			effectiveHunks.push(makeContextHunk(1, 1, expanded));
		} else {
			blocks.push({
				kind: "gap",
				gap: {
					id: beforeId,
					oldStart: 1,
					newStart: 1,
					count: beforeCount,
					label: `Expand ${beforeCount} ${beforeCount === 1 ? "line" : "lines"} above`,
				},
			});
		}
	}

	for (let hunkIndex = 0; hunkIndex < hunks.length; hunkIndex += 1) {
		const hunk = hunks[hunkIndex];
		if (hunk === undefined) {
			continue;
		}

		let gapFilledBeforeHunk = false;
		if (hunkIndex > 0) {
			const prev = hunks[hunkIndex - 1];
			if (prev !== undefined) {
				const prevOldEnd = prev.oldStart + prev.oldLines - 1;
				const prevNewEnd = prev.newStart + prev.newLines - 1;
				const gapCount = options.isDeleted
					? hunk.oldStart - prevOldEnd - 1
					: hunk.newStart - prevNewEnd - 1;
				if (gapCount > 0 && options.canExpand) {
					const gapId = `between:${hunkIndex}`;
					if (expandedGaps.has(gapId) && fullLines !== null) {
						const expanded = sliceContextLines(
							fullLines,
							prevOldEnd + 1,
							prevNewEnd + 1,
							gapCount,
							options.isDeleted,
						);
						pushLines(`gap-between-${hunkIndex}`, expanded);
						effectiveHunks.push(
							makeContextHunk(prevOldEnd + 1, prevNewEnd + 1, expanded),
						);
						gapFilledBeforeHunk = true;
					} else {
						blocks.push({
							kind: "gap",
							gap: {
								id: gapId,
								oldStart: prevOldEnd + 1,
								newStart: prevNewEnd + 1,
								count: gapCount,
								label: `Expand ${gapCount} ${gapCount === 1 ? "line" : "lines"}`,
							},
						});
					}
				}
			}
		}

		if (!gapFilledBeforeHunk) {
			blocks.push({
				kind: "hunk-header",
				key: `hunk-${hunkIndex}`,
				text: formatHunkHeader(hunk),
			});
		}

		pushLines(`hunk-${hunkIndex}`, hunk.lines);
		effectiveHunks.push(hunk);
	}

	const lastHunk = hunks[hunks.length - 1];
	if (lastHunk !== undefined && options.canExpand && !options.isDeleted) {
		const lastOldEnd = lastHunk.oldStart + lastHunk.oldLines - 1;
		const lastNewEnd = lastHunk.newStart + lastHunk.newLines - 1;
		const afterId = "after";
		if (fullLines !== null) {
			const remaining = fullLines.length - lastNewEnd;
			if (remaining > 0) {
				if (expandedGaps.has(afterId)) {
					const expanded = sliceContextLines(
						fullLines,
						lastOldEnd + 1,
						lastNewEnd + 1,
						remaining,
						false,
					);
					pushLines("gap-after", expanded);
					effectiveHunks.push(
						makeContextHunk(lastOldEnd + 1, lastNewEnd + 1, expanded),
					);
				} else {
					blocks.push({
						kind: "gap",
						gap: {
							id: afterId,
							oldStart: lastOldEnd + 1,
							newStart: lastNewEnd + 1,
							count: remaining,
							label: `Expand ${remaining} ${remaining === 1 ? "line" : "lines"} below`,
						},
					});
				}
			}
		} else {
			blocks.push({
				kind: "gap",
				gap: {
					id: afterId,
					oldStart: lastOldEnd + 1,
					newStart: lastNewEnd + 1,
					count: null,
					label: "Expand lines below",
				},
			});
		}
	}

	return {
		blocks,
		diffLines,
		codeText: codeLines.join("\n"),
		effectiveHunks,
	};
}

/**
 * Pairs a contiguous sequence of unified `IndexedDiffLine` entries into side-by-side split rows.
 *
 * Context lines appear on both sides of the same row. A run of deletions followed immediately
 * by a run of additions is zipped side-by-side so modifications align horizontally while
 * preserving every Base and working-tree line number in exact order.
 *
 * @param lines - Contiguous indexed diff lines from one hunk or expanded gap.
 * @returns Ordered side-by-side `SplitLinePair` rows.
 */
export function pairLinesForSplit(
	lines: readonly IndexedDiffLine[],
): SplitLinePair[] {
	const pairs: SplitLinePair[] = [];
	let index = 0;

	while (index < lines.length) {
		const current = lines[index];
		if (current === undefined) {
			break;
		}
		if (current.line.kind === "context") {
			pairs.push({ left: current, right: current });
			index += 1;
			continue;
		}

		const dels: IndexedDiffLine[] = [];
		while (index < lines.length && lines[index]?.line.kind === "del") {
			const delLine = lines[index];
			if (delLine !== undefined) {
				dels.push(delLine);
			}
			index += 1;
		}

		const adds: IndexedDiffLine[] = [];
		while (index < lines.length && lines[index]?.line.kind === "add") {
			const addLine = lines[index];
			if (addLine !== undefined) {
				adds.push(addLine);
			}
			index += 1;
		}

		const rowCount = Math.max(dels.length, adds.length);
		for (let i = 0; i < rowCount; i += 1) {
			pairs.push({
				left: dels[i] ?? null,
				right: adds[i] ?? null,
			});
		}
	}

	return pairs;
}

/**
 * Returns whether `(side, lineNo)` falls inside the active `selection`.
 *
 * @param selection - Active line selection, or `null`.
 * @param side - Diff side to check.
 * @param lineNo - 1-based line number, or `undefined`.
 */
export function isSideLineSelected(
	selection: LineSelection | null,
	side: Side,
	lineNo: number | undefined,
): boolean {
	if (selection === null || lineNo === undefined) {
		return false;
	}
	return (
		selection.side === side &&
		lineNo >= selection.start &&
		lineNo <= selection.end
	);
}

/** Formats a unified diff hunk header (`@@ -oldStart,oldLines +newStart,newLines @@ header`). */
function formatHunkHeader(hunk: Hunk): string {
	const baseHeader = `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`;
	return hunk.header.length > 0 ? `${baseHeader} ${hunk.header}` : baseHeader;
}

/** Extracts `count` unchanged context `DiffLine`s from `fullLines` starting at `oldStart`/`newStart`. */
function sliceContextLines(
	fullLines: readonly string[],
	oldStart: number,
	newStart: number,
	count: number,
	isDeleted: boolean,
): DiffLine[] {
	const result: DiffLine[] = [];
	for (let offset = 0; offset < count; offset += 1) {
		const oldNo = oldStart + offset;
		const newNo = newStart + offset;
		const sourceIdx = (isDeleted ? oldNo : newNo) - 1;
		const text = fullLines[sourceIdx];
		if (text === undefined) {
			break;
		}
		result.push({
			kind: "context",
			oldNo,
			newNo,
			text,
		});
	}
	return result;
}

/** Wraps expanded context lines into a `Hunk` so `extractLineAnchor` can index them. */
function makeContextHunk(
	oldStart: number,
	newStart: number,
	lines: readonly DiffLine[],
): Hunk {
	return {
		oldStart,
		oldLines: lines.length,
		newStart,
		newLines: lines.length,
		header: "",
		lines,
	};
}
