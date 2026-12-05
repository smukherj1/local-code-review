import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
	CollapsedReason,
	CreateThreadRequest,
	DiffLine,
	FileDiff,
	Hunk,
	PendingStatusChange,
	Side,
	ThreadDto,
} from "../../shared/index.js";
import {
	detectLanguage,
	highlightFile,
	type TokenLine,
} from "../highlight/index.js";
import { Composer } from "./Composer.js";
import styles from "./DiffView.module.css";
import {
	computeLineSelection,
	LineGutter,
	type LineGutterClick,
	type LineSelection,
} from "./LineGutter.js";
import { ThreadCard } from "./ThreadCard.js";

/** Supported diff presentation layouts (`"split"` is added in M15). */
export type DiffLayout = "unified";

/** Line Thread paired with its display position on the currently loaded diff. */
export type DisplayLineThread = {
	/** Underlying Line Thread DTO from `GET ui/state`. */
	readonly thread: Extract<ThreadDto, { kind: "line" }>;
	/** Display path on the loaded diff. */
	readonly path: string;
	/** Diff side (`"base"` or `"work"`) where the Thread attaches. */
	readonly side: Side;
	/** 1-based inclusive start line on the loaded diff. */
	readonly start: number;
	/** 1-based inclusive end line on the loaded diff. */
	readonly end: number;
	/** Whether the Thread is Outdated on the loaded diff. */
	readonly outdated: boolean;
};

/** Props for `<DiffView>`. */
export type DiffViewProps = {
	/** Parsed diff for the single file currently selected in the sidebar. */
	readonly file: FileDiff;
	/** Diff layout mode (`"unified"`). */
	readonly layout: DiffLayout;
	/** Base SHA of the loaded diff, sent when creating a Line Thread. */
	readonly base?: string;
	/** Line Threads positioned on `file.path` for the currently loaded diff. */
	readonly threads?: readonly DisplayLineThread[];
	/** Creates a new Line Thread when the Reviewer submits the inline `<Composer>`. */
	readonly onCreateThread?: (
		request: CreateThreadRequest,
	) => void | Promise<void>;
	/** Adds a Draft reply Comment to an inline Thread. */
	readonly onReply?: (threadId: number, body: string) => void | Promise<void>;
	/** Edits a Draft Comment on an inline Thread. */
	readonly onEditComment?: (
		commentId: string,
		body: string,
	) => void | Promise<void>;
	/** Deletes a Draft Comment on an inline Thread. */
	readonly onDeleteComment?: (commentId: string) => void | Promise<void>;
	/** Drafts a pending `"resolve"` or `"reopen"` status change on an inline Thread. */
	readonly onSetPendingStatus?: (
		threadId: number,
		change: PendingStatusChange,
	) => void | Promise<void>;
	/** Undoes a drafted pending status change on an inline Thread. */
	readonly onClearPendingStatus?: (threadId: number) => void | Promise<void>;
	/** Disables Thread mutation controls while a request is in flight. */
	readonly isBusy?: boolean;
	/** Optional error message from the last Thread creation attempt. */
	readonly createError?: string | null;
	/** Loads full hunks on demand when the Reviewer clicks "Load anyway" on a collapsed file (D4). */
	readonly onLoadAnyway?: (path: string) => void | Promise<void>;
	/** Disables the "Load anyway" button while hunks are being fetched. */
	readonly isLoadingCollapsed?: boolean;
	/** Optional error message from the last "Load anyway" request. */
	readonly loadCollapsedError?: string | null;
};

/** Flattened virtualized row representing a hunk header, diff line, inline Thread, or Composer. */
type DiffRow =
	| {
			/** Row kind for a unified hunk header (`@@ ... @@`). */
			readonly kind: "hunk-header";
			/** Stable key for React reconciliation. */
			readonly key: string;
			/** Formatted unified hunk header text. */
			readonly text: string;
	  }
	| {
			/** Row kind for an individual context, added, or deleted diff line. */
			readonly kind: "line";
			/** Stable key for React reconciliation. */
			readonly key: string;
			/** 0-based index into the flattened code lines array for syntax token lookup. */
			readonly codeIndex: number;
			/** Underlying `DiffLine` data from the hunk. */
			readonly line: DiffLine;
	  }
	| {
			/** Row kind for an inline Line Thread rendered beneath its anchored end line. */
			readonly kind: "thread";
			/** Stable key for React reconciliation. */
			readonly key: string;
			/** Thread and its pinned display position on the loaded diff. */
			readonly item: DisplayLineThread;
	  }
	| {
			/** Row kind for the inline `<Composer>` rendered beneath the active line selection. */
			readonly kind: "composer";
			/** Stable key for React reconciliation. */
			readonly key: string;
			/** Active line selection being commented on. */
			readonly selection: LineSelection;
	  };

/** Fixed pixel height of each hunk header or diff line row for TanStack Virtual estimation. */
const ROW_HEIGHT_PX = 22;

/** Estimated pixel height for an inline `<ThreadCard>` before dynamic measurement. */
const THREAD_ROW_ESTIMATE_PX = 180;

/** Estimated pixel height for an inline `<Composer>` before dynamic measurement. */
const COMPOSER_ROW_ESTIMATE_PX = 160;

/** Number of extra rows rendered above and below the viewport for smooth scrolling. */
const VIRTUAL_OVERSCAN = 10;

/** Fallback viewport rect used before ResizeObserver fires (and in headless DOM tests). */
const INITIAL_VIEWPORT_RECT = { width: 800, height: 600 };

/** Default no-op callback used when `<DiffView>` is rendered read-only. */
const NOOP = (): void => undefined;

/**
 * Virtualised single-file diff viewer built on TanStack Virtual.
 *
 * Renders unified hunk headers, clickable `<LineGutter>` cells for single-line or shift-click
 * range selection, lazy Shiki syntax highlighting, inline `<ThreadCard>`s pinned to the loaded
 * diff positions, and an inline `<Composer>` for creating new Line Threads.
 *
 * @param props - File diff, layout, positioned Threads, and mutation callbacks.
 */
export function DiffView({
	file,
	layout,
	base = "",
	threads = [],
	onCreateThread = NOOP,
	onReply = NOOP,
	onEditComment = NOOP,
	onDeleteComment = NOOP,
	onSetPendingStatus = NOOP,
	onClearPendingStatus = NOOP,
	isBusy = false,
	createError = null,
	onLoadAnyway,
	isLoadingCollapsed = false,
	loadCollapsedError = null,
}: DiffViewProps) {
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const [selection, setSelection] = useState<LineSelection | null>(null);

	// Clear any active line selection when switching to a different file.
	// biome-ignore lint/correctness/useExhaustiveDependencies: reset selection specifically on file path change
	useEffect(() => {
		setSelection(null);
	}, [file.path]);

	const { diffLines, codeText } = useMemo(
		() => collectDiffLines(file.hunks),
		[file.hunks],
	);

	const { rows, unattachedThreads } = useMemo(
		() => buildVirtualRows(file.hunks, threads, selection),
		[file.hunks, threads, selection],
	);

	const lang = useMemo(() => detectLanguage(file.path), [file.path]);
	const [tokens, setTokens] = useState<readonly TokenLine[] | null>(null);

	useEffect(() => {
		setTokens(null);
		if (lang === null || codeText.length === 0) {
			return;
		}
		let cancelled = false;
		void highlightFile(codeText, lang).then((highlighted) => {
			if (!cancelled) {
				setTokens(highlighted);
			}
		});
		return () => {
			cancelled = true;
		};
	}, [codeText, lang]);

	const virtualizer = useVirtualizer({
		count: rows.length,
		getScrollElement: () => scrollRef.current,
		estimateSize: (index) => estimateRowHeight(rows[index]),
		measureElement: (element) => {
			const measured = element.getBoundingClientRect().height;
			if (measured > 0) {
				return measured;
			}
			const idx = Number(element.getAttribute("data-index"));
			return estimateRowHeight(rows[idx]);
		},
		overscan: VIRTUAL_OVERSCAN,
		initialRect: INITIAL_VIEWPORT_RECT,
	});

	const handleLineClick = (click: LineGutterClick): void => {
		setSelection((current) => computeLineSelection(current, click, diffLines));
	};

	const handleCreateThread = async (
		request: CreateThreadRequest,
	): Promise<void> => {
		await onCreateThread(request);
		setSelection(null);
	};

	const headerTitle =
		file.status === "renamed" && file.oldPath
			? `${file.oldPath} → ${file.path}`
			: file.path;

	return (
		<section
			className={styles.container}
			data-layout={layout}
			aria-label={`Diff for ${file.path}`}
		>
			<header className={styles.header}>
				<span className={styles.filePath}>{headerTitle}</span>
				{file.submodule !== undefined && (
					<span className={styles.statusBadge} data-testid="submodule-summary">
						{file.submodule.summary}
					</span>
				)}
				<span className={styles.statusBadge}>{file.status}</span>
			</header>

			{unattachedThreads.length > 0 && (
				<div className={styles.unattachedThreads}>
					{unattachedThreads.map((item) => (
						<div
							key={item.thread.id}
							data-thread-anchor-side={item.side}
							data-thread-anchor-start={item.start}
							data-thread-anchor-end={item.end}
						>
							<ThreadCard
								thread={item.thread}
								rangeLabel={formatDisplayRange(item)}
								outdated={item.outdated}
								onReply={onReply}
								onEditComment={onEditComment}
								onDeleteComment={onDeleteComment}
								onSetPendingStatus={onSetPendingStatus}
								onClearPendingStatus={onClearPendingStatus}
								isBusy={isBusy}
							/>
						</div>
					))}
				</div>
			)}

			{file.reviewable.kind === "binary" ? (
				<div
					className={styles.reviewabilityNotice}
					data-testid="binary-file-notice"
				>
					Binary file — changed, not reviewable.
				</div>
			) : file.reviewable.kind === "collapsed" ? (
				<div
					className={styles.reviewabilityNotice}
					data-testid="collapsed-file-notice"
				>
					<span>{formatCollapsedNotice(file.reviewable.reason)}</span>
					<button
						type="button"
						className={styles.loadAnywayButton}
						disabled={isLoadingCollapsed}
						onClick={() => void onLoadAnyway?.(file.path)}
					>
						{isLoadingCollapsed ? "Loading…" : "Load anyway"}
					</button>
					{loadCollapsedError !== null && (
						<span className={styles.loadError} role="alert">
							{loadCollapsedError}
						</span>
					)}
				</div>
			) : rows.length === 0 ? (
				<div className={styles.empty}>
					{file.submodule !== undefined
						? file.submodule.summary
						: "No line changes to display."}
				</div>
			) : (
				<div ref={scrollRef} className={styles.scroller}>
					<div
						className={styles.virtualInner}
						style={{ height: `${virtualizer.getTotalSize()}px` }}
					>
						{virtualizer.getVirtualItems().map((virtualRow) => {
							const row = rows[virtualRow.index];
							if (row === undefined) {
								return null;
							}
							return renderDiffRow({
								row,
								rowIndex: virtualRow.index,
								offsetY: virtualRow.start,
								measureRef: virtualizer.measureElement,
								tokens,
								file,
								base,
								selection,
								onLineClick: handleLineClick,
								onCreateThread: handleCreateThread,
								onCancelComposer: () => setSelection(null),
								onReply,
								onEditComment,
								onDeleteComment,
								onSetPendingStatus,
								onClearPendingStatus,
								isBusy,
								createError,
							});
						})}
					</div>
				</div>
			)}
		</section>
	);
}

/**
 * Collects all diff lines across hunks in display order and joins them for Shiki highlighting.
 */
function collectDiffLines(hunks: readonly Hunk[]): {
	diffLines: DiffLine[];
	codeText: string;
} {
	const diffLines: DiffLine[] = [];
	const codeLines: string[] = [];

	for (const hunk of hunks) {
		for (const line of hunk.lines) {
			diffLines.push(line);
			codeLines.push(line.text);
		}
	}

	return { diffLines, codeText: codeLines.join("\n") };
}

/**
 * Flattens hunks into virtualized rows, inserting inline Threads beneath their anchored end line
 * and the inline `<Composer>` beneath the active selection's end line.
 */
function buildVirtualRows(
	hunks: readonly Hunk[],
	threads: readonly DisplayLineThread[],
	selection: LineSelection | null,
): { rows: DiffRow[]; unattachedThreads: DisplayLineThread[] } {
	const rows: DiffRow[] = [];
	const threadsByEndKey = groupThreadsByEndKey(threads);
	const attachedIds = new Set<number>();
	let codeIndex = 0;
	let composerInserted = false;

	for (let hunkIndex = 0; hunkIndex < hunks.length; hunkIndex += 1) {
		const hunk = hunks[hunkIndex];
		if (hunk === undefined) {
			continue;
		}
		rows.push({
			kind: "hunk-header",
			key: `hunk-${hunkIndex}`,
			text: formatHunkHeader(hunk),
		});

		for (const line of hunk.lines) {
			const currentCodeIndex = codeIndex;
			codeIndex += 1;
			rows.push({
				kind: "line",
				key: `line-${currentCodeIndex}`,
				codeIndex: currentCodeIndex,
				line,
			});

			for (const item of matchingThreadsForLine(line, threadsByEndKey)) {
				if (!attachedIds.has(item.thread.id)) {
					attachedIds.add(item.thread.id);
					rows.push({
						kind: "thread",
						key: `thread-${item.thread.id}`,
						item,
					});
				}
			}

			if (
				!composerInserted &&
				selection !== null &&
				matchesSelectionEnd(line, selection)
			) {
				composerInserted = true;
				rows.push({
					kind: "composer",
					key: `composer-${selection.side}-${selection.start}-${selection.end}`,
					selection,
				});
			}
		}
	}

	const unattachedThreads = threads.filter(
		(item) => !attachedIds.has(item.thread.id),
	);
	return { rows, unattachedThreads };
}

/** Groups Line Threads by `"<side>:<end>"` so they attach beneath their end line. */
function groupThreadsByEndKey(
	threads: readonly DisplayLineThread[],
): Map<string, DisplayLineThread[]> {
	const map = new Map<string, DisplayLineThread[]>();
	for (const item of threads) {
		const key = `${item.side}:${item.end}`;
		const bucket = map.get(key);
		if (bucket !== undefined) {
			bucket.push(item);
		} else {
			map.set(key, [item]);
		}
	}
	return map;
}

/** Returns all Line Threads whose `(side, end)` matches the given diff line. */
function matchingThreadsForLine(
	line: DiffLine,
	threadsByEndKey: Map<string, DisplayLineThread[]>,
): DisplayLineThread[] {
	const matched: DisplayLineThread[] = [];
	if (line.oldNo !== undefined) {
		const baseMatches = threadsByEndKey.get(`base:${line.oldNo}`);
		if (baseMatches !== undefined) {
			matched.push(...baseMatches);
		}
	}
	if (line.newNo !== undefined) {
		const workMatches = threadsByEndKey.get(`work:${line.newNo}`);
		if (workMatches !== undefined) {
			matched.push(...workMatches);
		}
	}
	return matched;
}

/** Returns true when `line` is the end line of `selection` on `selection.side`. */
function matchesSelectionEnd(
	line: DiffLine,
	selection: LineSelection,
): boolean {
	const lineNo = selection.side === "base" ? line.oldNo : line.newNo;
	return lineNo === selection.end;
}

/** Returns the estimated pixel height for a virtualized row. */
function estimateRowHeight(row: DiffRow | undefined): number {
	if (row === undefined) {
		return ROW_HEIGHT_PX;
	}
	switch (row.kind) {
		case "thread":
			return THREAD_ROW_ESTIMATE_PX;
		case "composer":
			return COMPOSER_ROW_ESTIMATE_PX;
		case "hunk-header":
		case "line":
			return ROW_HEIGHT_PX;
	}
}

/** Formats a human-readable explanation for why a file's hunks are collapsed by default (D4). */
function formatCollapsedNotice(reason: CollapsedReason): string {
	switch (reason) {
		case "large":
			return "Large file collapsed by default.";
		case "lockfile":
			return "Lockfile collapsed by default.";
		case "generated":
			return "Generated file collapsed by default.";
	}
}

/** Formats a unified diff hunk header (`@@ -oldStart,oldLines +newStart,newLines @@ header`). */
function formatHunkHeader(hunk: Hunk): string {
	const baseHeader = `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`;
	return hunk.header.length > 0 ? `${baseHeader} ${hunk.header}` : baseHeader;
}

/** Formats a Thread's display anchor range as `"base L10"` or `"work L10–L12"`. */
function formatDisplayRange(item: DisplayLineThread): string {
	const range =
		item.start === item.end ? `L${item.start}` : `L${item.start}–L${item.end}`;
	return `${item.side} ${range}`;
}

/** Arguments for `renderDiffRow`. */
type RenderRowArgs = {
	readonly row: DiffRow;
	readonly rowIndex: number;
	readonly offsetY: number;
	readonly measureRef: (node: HTMLElement | null) => void;
	readonly tokens: readonly TokenLine[] | null;
	readonly file: FileDiff;
	readonly base: string;
	readonly selection: LineSelection | null;
	readonly onLineClick: (click: LineGutterClick) => void;
	readonly onCreateThread: (request: CreateThreadRequest) => Promise<void>;
	readonly onCancelComposer: () => void;
	readonly onReply: (threadId: number, body: string) => void | Promise<void>;
	readonly onEditComment: (
		commentId: string,
		body: string,
	) => void | Promise<void>;
	readonly onDeleteComment: (commentId: string) => void | Promise<void>;
	readonly onSetPendingStatus: (
		threadId: number,
		change: PendingStatusChange,
	) => void | Promise<void>;
	readonly onClearPendingStatus: (threadId: number) => void | Promise<void>;
	readonly isBusy: boolean;
	readonly createError: string | null;
};

/** Renders one virtualized row (hunk header, diff line, inline Thread, or Composer). */
function renderDiffRow(args: RenderRowArgs) {
	const { row, rowIndex, offsetY, measureRef } = args;

	if (row.kind === "hunk-header") {
		return (
			<div
				key={row.key}
				className={styles.hunkHeader}
				data-row-kind="hunk-header"
				style={{ transform: `translateY(${offsetY}px)` }}
			>
				{row.text}
			</div>
		);
	}

	if (row.kind === "thread") {
		const { item } = row;
		return (
			<div
				key={row.key}
				ref={measureRef}
				data-index={rowIndex}
				className={styles.inlineRow}
				data-row-kind="thread"
				data-thread-anchor-side={item.side}
				data-thread-anchor-start={item.start}
				data-thread-anchor-end={item.end}
				style={{ transform: `translateY(${offsetY}px)` }}
			>
				<ThreadCard
					thread={item.thread}
					rangeLabel={formatDisplayRange(item)}
					outdated={item.outdated}
					onReply={args.onReply}
					onEditComment={args.onEditComment}
					onDeleteComment={args.onDeleteComment}
					onSetPendingStatus={args.onSetPendingStatus}
					onClearPendingStatus={args.onClearPendingStatus}
					isBusy={args.isBusy}
				/>
			</div>
		);
	}

	if (row.kind === "composer") {
		return (
			<div
				key={row.key}
				ref={measureRef}
				data-index={rowIndex}
				className={styles.inlineRow}
				data-row-kind="composer"
				style={{ transform: `translateY(${offsetY}px)` }}
			>
				<Composer
					target={{
						kind: "line",
						base: args.base,
						file: args.file,
						side: row.selection.side,
						start: row.selection.start,
						end: row.selection.end,
					}}
					onSubmit={args.onCreateThread}
					onCancel={args.onCancelComposer}
					isSubmitting={args.isBusy}
					error={args.createError}
				/>
			</div>
		);
	}

	const { line, codeIndex } = row;
	const rowClass = getLineRowClass(line.kind);
	const marker = getLineMarker(line.kind);
	const lineTokens = args.tokens?.[codeIndex];
	const selectedClass = isDiffLineInSelection(line, args.selection)
		? styles.rowSelected
		: "";

	return (
		<div
			key={row.key}
			className={`${styles.row} ${rowClass} ${selectedClass}`}
			data-row-kind={line.kind}
			data-old-line={line.oldNo ?? ""}
			data-new-line={line.newNo ?? ""}
			style={{ transform: `translateY(${offsetY}px)` }}
		>
			<LineGutter
				line={line}
				rowIndex={codeIndex}
				selection={args.selection}
				onLineClick={args.onLineClick}
			/>
			<span className={styles.marker} data-testid="line-marker">
				{marker}
			</span>
			<span className={styles.code}>
				{lineTokens !== undefined ? renderTokens(lineTokens) : line.text}
			</span>
		</div>
	);
}

/** Returns true when `line` falls within the active single-side selection range. */
function isDiffLineInSelection(
	line: DiffLine,
	selection: LineSelection | null,
): boolean {
	if (selection === null) {
		return false;
	}
	const lineNo = selection.side === "base" ? line.oldNo : line.newNo;
	return (
		lineNo !== undefined && lineNo >= selection.start && lineNo <= selection.end
	);
}

/** Renders a `TokenLine` as React `<span>` elements using CSS Module classes only. */
function renderTokens(lineTokens: TokenLine) {
	let offset = 0;
	return lineTokens.map((token) => {
		const startOffset = offset;
		offset += token.content.length;
		return (
			<span key={startOffset} className={token.className}>
				{token.content}
			</span>
		);
	});
}

/** Returns the CSS Module modifier class for a diff line kind. */
function getLineRowClass(kind: DiffLine["kind"]): string {
	switch (kind) {
		case "add":
			return styles.rowAdd ?? "";
		case "del":
			return styles.rowDel ?? "";
		case "context":
			return styles.rowContext ?? "";
	}
}

/** Returns the single-character gutter marker for a diff line kind. */
function getLineMarker(kind: DiffLine["kind"]): string {
	switch (kind) {
		case "add":
			return "+";
		case "del":
			return "-";
		case "context":
			return " ";
	}
}
