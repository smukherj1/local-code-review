import { useVirtualizer } from "@tanstack/react-virtual";
import {
	type MouseEvent,
	type RefObject,
	useEffect,
	useImperativeHandle,
	useMemo,
	useRef,
	useState,
} from "react";
import type {
	CollapsedReason,
	CreateThreadRequest,
	DiffLine,
	FileDiff,
	PendingStatusChange,
	Side,
	ThreadDto,
} from "../../shared/index.js";
import { useFile } from "../api/index.js";
import {
	detectLanguage,
	highlightFile,
	type TokenLine,
} from "../highlight/index.js";
import { Composer } from "./Composer.js";
import styles from "./DiffView.module.css";
import {
	buildDisplayBlocks,
	buildUnchangedHunks,
	type ContextGap,
	type DiffLayout,
	type DiffViewFile,
	type DisplayBlock,
	type IndexedDiffLine,
	isSideLineSelected,
	pairLinesForSplit,
	type SplitLinePair,
	splitFileLines,
	type UnchangedFileEntry,
} from "./diff-model.js";
import {
	computeLineSelection,
	LineGutter,
	type LineGutterClick,
	type LineSelection,
} from "./LineGutter.js";
import { ThreadCard } from "./ThreadCard.js";

export type { DiffLayout, DiffViewFile, UnchangedFileEntry };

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

/** Imperative navigation handle exposed by `<DiffView>` for keyboard shortcuts (U5). */
export type DiffViewHandle = {
	/** Scrolls to the next hunk header in the current file. */
	readonly nextHunk: () => void;
	/** Scrolls to the previous hunk header in the current file. */
	readonly prevHunk: () => void;
	/** Opens the inline `<Composer>` on the current hunk's first commentable line. */
	readonly startComment: () => void;
	/** Scrolls the inline `<ThreadCard>` for `threadId` into view if present in this file. */
	readonly scrollToThread: (threadId: number) => void;
};

/** Props for `<DiffView>`. */
export type DiffViewProps = {
	/** Parsed diff for a changed file, or an unchanged workspace file entry (T2). */
	readonly file: DiffViewFile;
	/** Diff layout mode (`"unified"` or `"split"`). */
	readonly layout: DiffLayout;
	/** Optional callback invoked when the Reviewer toggles between Unified and Split layouts. */
	readonly onLayoutChange?: (layout: DiffLayout) => void;
	/** Base SHA of the loaded diff, sent when creating a Line Thread. */
	readonly base?: string;
	/** Snapshot tree SHA of the loaded diff, used by `useFile` for context expansion and unchanged files. */
	readonly snapshot?: string;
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
	/** Optional ref receiving imperative hunk, Thread, and Composer navigation controls (U5). */
	readonly navRef?: RefObject<DiffViewHandle | null>;
};

/** Flattened virtualized row representing a hunk header, gap control, diff line, split pair, Thread, or Composer. */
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
			/** Row kind for an expandable context gap between hunks (or at file start/end). */
			readonly kind: "expand";
			/** Stable key for React reconciliation. */
			readonly key: string;
			/** Gap metadata driving the expand button. */
			readonly gap: ContextGap;
	  }
	| {
			/** Row kind for an individual context, added, or deleted diff line (unified layout). */
			readonly kind: "line";
			/** Stable key for React reconciliation. */
			readonly key: string;
			/** 0-based index into the flattened code lines array for syntax token lookup. */
			readonly codeIndex: number;
			/** Underlying `DiffLine` data from the hunk. */
			readonly line: DiffLine;
	  }
	| {
			/** Row kind for a side-by-side pair of Base and working-tree lines (split layout). */
			readonly kind: "split-line";
			/** Stable key for React reconciliation. */
			readonly key: string;
			/** Paired Base (`left`) and working-tree (`right`) lines. */
			readonly pair: SplitLinePair;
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

/** Fixed pixel height of each hunk header, expand control, or diff line row for TanStack Virtual. */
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
 * Virtualised single-file diff and full-file viewer built on TanStack Virtual.
 *
 * Supports unified and split layouts (D3), expandable context from `useFile`, unchanged
 * workspace files with Line Threads on any line (T2), clickable `<LineGutter>` range selection,
 * lazy Shiki syntax highlighting, inline `<ThreadCard>`s, and an inline `<Composer>`.
 *
 * @param props - File diff or unchanged file entry, layout, snapshot, Threads, and callbacks.
 */
export function DiffView({
	file,
	layout,
	onLayoutChange,
	base = "",
	snapshot,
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
	navRef,
}: DiffViewProps) {
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const hunkIndexRef = useRef<number>(-1);
	const [selection, setSelection] = useState<LineSelection | null>(null);
	const [expandedGaps, setExpandedGaps] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const [forceLoadFile, setForceLoadFile] = useState(false);

	const isUnchanged = file.status === "unchanged";
	const isDeleted = !isUnchanged && file.status === "deleted";
	const fileSide: Side = isDeleted ? "base" : "work";
	const shouldFetchFullFile = isUnchanged || expandedGaps.size > 0;
	const fullFileQuery = useFile(
		shouldFetchFullFile && snapshot ? snapshot : null,
		shouldFetchFullFile ? file.path : null,
		fileSide,
		forceLoadFile,
	);
	const fullFileContent = fullFileQuery?.data;

	// Reset local selection and expanded context whenever the selected file or snapshot changes.
	// biome-ignore lint/correctness/useExhaustiveDependencies: reset local view state on file or snapshot change
	useEffect(() => {
		hunkIndexRef.current = -1;
		setSelection(null);
		setExpandedGaps(new Set());
		setForceLoadFile(false);
	}, [file.path, snapshot]);

	const fullLines = useMemo(() => {
		if (fullFileContent?.kind !== "text") {
			return null;
		}
		return splitFileLines(fullFileContent.text);
	}, [fullFileContent]);

	const baseHunks = useMemo(() => {
		if (isUnchanged) {
			return fullLines !== null ? buildUnchangedHunks(fullLines) : [];
		}
		return file.hunks;
	}, [isUnchanged, fullLines, file]);

	const canExpand =
		!isUnchanged &&
		snapshot !== undefined &&
		snapshot.length > 0 &&
		file.status !== "added" &&
		file.status !== "submodule" &&
		file.status !== "symlink" &&
		file.reviewable.kind === "ok";

	const { blocks, diffLines, codeText, effectiveHunks } = useMemo(
		() =>
			buildDisplayBlocks(baseHunks, expandedGaps, fullLines, {
				isUnchanged,
				isDeleted,
				canExpand,
			}),
		[baseHunks, expandedGaps, fullLines, isUnchanged, isDeleted, canExpand],
	);

	// Synthetic FileDiff passed to Composer so expanded context and unchanged files
	// provide full T3 snapshot/context extraction and the right basePath.
	const composerFile = useMemo<FileDiff>(() => {
		if (isUnchanged) {
			return {
				path: file.path,
				status: "modified",
				reviewable: { kind: "ok" },
				hunks: effectiveHunks,
			};
		}
		return {
			...file,
			hunks: effectiveHunks,
		};
	}, [isUnchanged, file, effectiveHunks]);

	const { rows, unattachedThreads } = useMemo(
		() => buildVirtualRows(blocks, layout, threads, selection),
		[blocks, layout, threads, selection],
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

	useImperativeHandle(navRef, () => {
		const hunkRowIndices: number[] = [];
		for (let i = 0; i < rows.length; i += 1) {
			if (rows[i]?.kind === "hunk-header") {
				hunkRowIndices.push(i);
			}
		}

		const jumpToHunk = (delta: 1 | -1): void => {
			if (hunkRowIndices.length === 0) {
				return;
			}
			const nextPos =
				hunkIndexRef.current < 0
					? delta > 0
						? 0
						: hunkRowIndices.length - 1
					: (hunkIndexRef.current + delta + hunkRowIndices.length) %
						hunkRowIndices.length;
			hunkIndexRef.current = nextPos;
			const rowIdx = hunkRowIndices[nextPos];
			if (rowIdx !== undefined) {
				virtualizer.scrollToIndex(rowIdx, { align: "start" });
			}
		};

		const openCommentAtActiveHunk = (): void => {
			const targetRow =
				hunkIndexRef.current >= 0
					? (hunkRowIndices[hunkIndexRef.current] ?? 0)
					: 0;
			const candidate = findFirstCommentableLine(rows, targetRow);
			if (candidate === null) {
				return;
			}
			setSelection({
				side: candidate.side,
				start: candidate.lineNo,
				end: candidate.lineNo,
				anchorLine: candidate.lineNo,
				anchorRowIndex: candidate.rowIndex,
			});
		};

		const scrollToThread = (threadId: number): void => {
			const idx = rows.findIndex(
				(row) => row.kind === "thread" && row.item.thread.id === threadId,
			);
			if (idx >= 0) {
				virtualizer.scrollToIndex(idx, { align: "center" });
			}
		};

		return {
			nextHunk: () => jumpToHunk(1),
			prevHunk: () => jumpToHunk(-1),
			startComment: openCommentAtActiveHunk,
			scrollToThread,
		};
	}, [rows, virtualizer]);

	const handleLineClick = (click: LineGutterClick): void => {
		setSelection((current) => computeLineSelection(current, click, diffLines));
	};

	const handleExpandGap = (gapId: string): void => {
		setExpandedGaps((prev) => {
			if (prev.has(gapId)) {
				return prev;
			}
			const next = new Set(prev);
			next.add(gapId);
			return next;
		});
	};

	const handleCreateThread = async (
		request: CreateThreadRequest,
	): Promise<void> => {
		await onCreateThread(request);
		setSelection(null);
	};

	const headerTitle =
		!isUnchanged && file.status === "renamed" && file.oldPath
			? `${file.oldPath} → ${file.path}`
			: file.path;

	const isLoadingFullFile =
		fullFileQuery?.isPending === true || fullFileQuery?.isFetching === true;

	return (
		<section
			className={styles.container}
			data-layout={layout}
			aria-label={`Diff for ${file.path}`}
		>
			<header className={styles.header}>
				<div className={styles.headerLeft}>
					<span className={styles.filePath}>{headerTitle}</span>
					{!isUnchanged && file.submodule !== undefined && (
						<span
							className={styles.statusBadge}
							data-testid="submodule-summary"
						>
							{file.submodule.summary}
						</span>
					)}
					<span className={styles.statusBadge}>{file.status}</span>
				</div>
				{onLayoutChange !== undefined && !isUnchanged && (
					<fieldset className={styles.layoutToggle} aria-label="Diff layout">
						<button
							type="button"
							className={
								layout === "unified"
									? `${styles.layoutButton} ${styles.layoutButtonActive}`
									: styles.layoutButton
							}
							aria-pressed={layout === "unified"}
							onClick={() => onLayoutChange("unified")}
						>
							Unified
						</button>
						<button
							type="button"
							className={
								layout === "split"
									? `${styles.layoutButton} ${styles.layoutButtonActive}`
									: styles.layoutButton
							}
							aria-pressed={layout === "split"}
							onClick={() => onLayoutChange("split")}
						>
							Split
						</button>
					</fieldset>
				)}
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

			{renderBody({
				file,
				isUnchanged,
				fullFileContent,
				isLoadingFullFile,
				fullFileError: fullFileQuery?.isError
					? fullFileQuery.error instanceof Error
						? fullFileQuery.error.message
						: "Failed to load file."
					: null,
				onForceLoadFile: () => setForceLoadFile(true),
				onLoadAnyway,
				isLoadingCollapsed,
				loadCollapsedError,
				rows,
				scrollRef,
				virtualizer,
				tokens,
				composerFile,
				base,
				selection,
				onLineClick: handleLineClick,
				onExpandGap: handleExpandGap,
				onCreateThread: handleCreateThread,
				onCancelComposer: () => setSelection(null),
				onReply,
				onEditComment,
				onDeleteComment,
				onSetPendingStatus,
				onClearPendingStatus,
				isBusy,
				createError,
			})}
		</section>
	);
}

/** Arguments for rendering the main body area of `<DiffView>`. */
type RenderBodyArgs = {
	readonly file: DiffViewFile;
	readonly isUnchanged: boolean;
	readonly fullFileContent:
		| { readonly kind: "text"; readonly text: string }
		| { readonly kind: "binary" }
		| { readonly kind: "too-large" }
		| { readonly kind: "missing" }
		| undefined;
	readonly isLoadingFullFile: boolean;
	readonly fullFileError: string | null;
	readonly onForceLoadFile: () => void;
	readonly onLoadAnyway?: (path: string) => void | Promise<void>;
	readonly isLoadingCollapsed: boolean;
	readonly loadCollapsedError: string | null;
	readonly rows: readonly DiffRow[];
	readonly scrollRef: React.RefObject<HTMLDivElement | null>;
	readonly virtualizer: ReturnType<
		typeof useVirtualizer<HTMLDivElement, Element>
	>;
	readonly tokens: readonly TokenLine[] | null;
	readonly composerFile: FileDiff;
	readonly base: string;
	readonly selection: LineSelection | null;
	readonly onLineClick: (click: LineGutterClick) => void;
	readonly onExpandGap: (gapId: string) => void;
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

/** Renders the reviewability notices, loading states, empty states, or virtualized rows. */
function renderBody(args: RenderBodyArgs) {
	const { file, fullFileContent, isLoadingFullFile } = args;

	if (file.status === "unchanged") {
		if (isLoadingFullFile && fullFileContent === undefined) {
			return <div className={styles.empty}>Loading file…</div>;
		}
		if (args.fullFileError !== null) {
			return (
				<div className={styles.reviewabilityNotice} role="alert">
					<span className={styles.loadError}>{args.fullFileError}</span>
				</div>
			);
		}
		if (fullFileContent?.kind === "binary") {
			return (
				<div
					className={styles.reviewabilityNotice}
					data-testid="binary-file-notice"
				>
					Binary file — not reviewable.
				</div>
			);
		}
		if (fullFileContent?.kind === "too-large") {
			return (
				<div
					className={styles.reviewabilityNotice}
					data-testid="collapsed-file-notice"
				>
					<span>Large file collapsed by default.</span>
					<button
						type="button"
						className={styles.loadAnywayButton}
						disabled={isLoadingFullFile}
						onClick={args.onForceLoadFile}
					>
						{isLoadingFullFile ? "Loading…" : "Load anyway"}
					</button>
				</div>
			);
		}
		if (fullFileContent?.kind === "missing") {
			return <div className={styles.empty}>File not found in snapshot.</div>;
		}
	} else {
		if (file.reviewable.kind === "binary") {
			return (
				<div
					className={styles.reviewabilityNotice}
					data-testid="binary-file-notice"
				>
					Binary file — changed, not reviewable.
				</div>
			);
		}
		if (file.reviewable.kind === "collapsed") {
			return (
				<div
					className={styles.reviewabilityNotice}
					data-testid="collapsed-file-notice"
				>
					<span>{formatCollapsedNotice(file.reviewable.reason)}</span>
					<button
						type="button"
						className={styles.loadAnywayButton}
						disabled={args.isLoadingCollapsed}
						onClick={() => void args.onLoadAnyway?.(file.path)}
					>
						{args.isLoadingCollapsed ? "Loading…" : "Load anyway"}
					</button>
					{args.loadCollapsedError !== null && (
						<span className={styles.loadError} role="alert">
							{args.loadCollapsedError}
						</span>
					)}
				</div>
			);
		}
	}

	if (args.rows.length === 0) {
		return (
			<div className={styles.empty}>
				{file.status !== "unchanged" && file.submodule !== undefined
					? file.submodule.summary
					: file.status === "unchanged"
						? "Empty file."
						: "No line changes to display."}
			</div>
		);
	}

	return (
		<div ref={args.scrollRef} className={styles.scroller}>
			<div
				className={styles.virtualInner}
				style={{ height: `${args.virtualizer.getTotalSize()}px` }}
			>
				{args.virtualizer.getVirtualItems().map((virtualRow) => {
					const row = args.rows[virtualRow.index];
					if (row === undefined) {
						return null;
					}
					return renderDiffRow({
						row,
						rowIndex: virtualRow.index,
						offsetY: virtualRow.start,
						measureRef: args.virtualizer.measureElement,
						tokens: args.tokens,
						file: args.composerFile,
						base: args.base,
						selection: args.selection,
						isLoadingFullFile,
						onLineClick: args.onLineClick,
						onExpandGap: args.onExpandGap,
						onCreateThread: args.onCreateThread,
						onCancelComposer: args.onCancelComposer,
						onReply: args.onReply,
						onEditComment: args.onEditComment,
						onDeleteComment: args.onDeleteComment,
						onSetPendingStatus: args.onSetPendingStatus,
						onClearPendingStatus: args.onClearPendingStatus,
						isBusy: args.isBusy,
						createError: args.createError,
					});
				})}
			</div>
		</div>
	);
}

/**
 * Flattens display blocks into virtualized rows for either `"unified"` or `"split"` layout,
 * inserting inline Threads beneath their anchored end line and `<Composer>` beneath the selection.
 */
function buildVirtualRows(
	blocks: readonly DisplayBlock[],
	layout: DiffLayout,
	threads: readonly DisplayLineThread[],
	selection: LineSelection | null,
): { rows: DiffRow[]; unattachedThreads: DisplayLineThread[] } {
	const rows: DiffRow[] = [];
	const threadsByEndKey = groupThreadsByEndKey(threads);
	const attachedIds = new Set<number>();
	let composerInserted = false;

	const appendInlineAttachments = (
		oldNo: number | undefined,
		newNo: number | undefined,
	): void => {
		for (const item of matchingThreadsForNumbers(
			oldNo,
			newNo,
			threadsByEndKey,
		)) {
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
			matchesSelectionEndNumbers(oldNo, newNo, selection)
		) {
			composerInserted = true;
			rows.push({
				kind: "composer",
				key: `composer-${selection.side}-${selection.start}-${selection.end}`,
				selection,
			});
		}
	};

	for (const block of blocks) {
		if (block.kind === "gap") {
			rows.push({
				kind: "expand",
				key: `expand-${block.gap.id}`,
				gap: block.gap,
			});
			continue;
		}
		if (block.kind === "hunk-header") {
			rows.push({
				kind: "hunk-header",
				key: block.key,
				text: block.text,
			});
			continue;
		}

		if (layout === "unified") {
			for (const entry of block.lines) {
				rows.push({
					kind: "line",
					key: `line-${entry.codeIndex}`,
					codeIndex: entry.codeIndex,
					line: entry.line,
				});
				appendInlineAttachments(entry.line.oldNo, entry.line.newNo);
			}
		} else {
			const pairs = pairLinesForSplit(block.lines);
			for (let pairIdx = 0; pairIdx < pairs.length; pairIdx += 1) {
				const pair = pairs[pairIdx];
				if (pair === undefined) {
					continue;
				}
				rows.push({
					kind: "split-line",
					key: `split-${block.keyPrefix}-${pairIdx}`,
					pair,
				});
				appendInlineAttachments(pair.left?.line.oldNo, pair.right?.line.newNo);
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

/** Returns all Line Threads whose `(side, end)` matches `(oldNo, newNo)`. */
function matchingThreadsForNumbers(
	oldNo: number | undefined,
	newNo: number | undefined,
	threadsByEndKey: Map<string, DisplayLineThread[]>,
): DisplayLineThread[] {
	const matched: DisplayLineThread[] = [];
	if (oldNo !== undefined) {
		const baseMatches = threadsByEndKey.get(`base:${oldNo}`);
		if (baseMatches !== undefined) {
			matched.push(...baseMatches);
		}
	}
	if (newNo !== undefined) {
		const workMatches = threadsByEndKey.get(`work:${newNo}`);
		if (workMatches !== undefined) {
			matched.push(...workMatches);
		}
	}
	return matched;
}

/** Returns true when `(oldNo, newNo)` includes the end line of `selection` on `selection.side`. */
function matchesSelectionEndNumbers(
	oldNo: number | undefined,
	newNo: number | undefined,
	selection: LineSelection,
): boolean {
	const lineNo = selection.side === "base" ? oldNo : newNo;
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
		case "expand":
		case "line":
		case "split-line":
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
	readonly isLoadingFullFile: boolean;
	readonly onLineClick: (click: LineGutterClick) => void;
	readonly onExpandGap: (gapId: string) => void;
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

/** Renders one virtualized row (hunk header, expand gap, diff line, split pair, Thread, or Composer). */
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

	if (row.kind === "expand") {
		return (
			<div
				key={row.key}
				className={styles.expandRow}
				data-row-kind="expand"
				data-gap-id={row.gap.id}
				style={{ transform: `translateY(${offsetY}px)` }}
			>
				<button
					type="button"
					className={styles.expandButton}
					data-testid={`expand-gap-${row.gap.id}`}
					disabled={args.isLoadingFullFile}
					onClick={() => args.onExpandGap(row.gap.id)}
				>
					{args.isLoadingFullFile ? "Loading context…" : row.gap.label}
				</button>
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

	if (row.kind === "split-line") {
		return renderSplitRow(
			row.key,
			row.pair,
			offsetY,
			args.tokens,
			args.selection,
			args.onLineClick,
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

/** Renders one side-by-side split row with independent Base (`left`) and work (`right`) cells. */
function renderSplitRow(
	key: string,
	pair: SplitLinePair,
	offsetY: number,
	tokens: readonly TokenLine[] | null,
	selection: LineSelection | null,
	onLineClick: (click: LineGutterClick) => void,
) {
	return (
		<div
			key={key}
			className={styles.splitRow}
			data-row-kind="split-line"
			data-old-line={pair.left?.line.oldNo ?? ""}
			data-new-line={pair.right?.line.newNo ?? ""}
			style={{ transform: `translateY(${offsetY}px)` }}
		>
			{renderSplitCell("base", pair.left, tokens, selection, onLineClick)}
			{renderSplitCell("work", pair.right, tokens, selection, onLineClick)}
		</div>
	);
}

/** Renders one half (Base or working-tree) of a split diff row. */
function renderSplitCell(
	side: Side,
	entry: IndexedDiffLine | null,
	tokens: readonly TokenLine[] | null,
	selection: LineSelection | null,
	onLineClick: (click: LineGutterClick) => void,
) {
	if (entry === null) {
		return (
			<div
				className={`${styles.splitPane} ${styles.splitEmpty}`}
				data-split-side={side}
			>
				<span
					className={styles.splitLineNumber}
					data-testid={side === "base" ? "old-line-no" : "new-line-no"}
				/>
				<span className={styles.marker} />
				<span className={styles.code} />
			</div>
		);
	}

	const { line, codeIndex } = entry;
	const lineNo = side === "base" ? line.oldNo : line.newNo;
	const rowClass = getLineRowClass(line.kind);
	const marker = getLineMarker(line.kind);
	const lineTokens = tokens?.[codeIndex];
	const selected = isSideLineSelected(selection, side, lineNo);

	const handleClick = (event: MouseEvent<HTMLButtonElement>): void => {
		if (lineNo === undefined) {
			return;
		}
		onLineClick({
			side,
			lineNo,
			rowIndex: codeIndex,
			shiftKey: event.shiftKey,
		});
	};

	return (
		<div
			className={`${styles.splitPane} ${rowClass} ${selected ? styles.rowSelected : ""}`}
			data-split-side={side}
		>
			{lineNo !== undefined ? (
				<button
					type="button"
					className={`${styles.splitLineNumber} ${styles.splitLineButton} ${selected ? styles.splitLineSelected : ""}`}
					data-testid={side === "base" ? "old-line-no" : "new-line-no"}
					data-side={side}
					aria-label={`Comment on ${side} line ${lineNo}`}
					onClick={handleClick}
				>
					{lineNo}
				</button>
			) : (
				<span
					className={styles.splitLineNumber}
					data-testid={side === "base" ? "old-line-no" : "new-line-no"}
				/>
			)}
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

/**
 * Finds the first commentable line at or after `startIndex` in `rows`, falling back
 * to the beginning of `rows` if none appears after `startIndex`.
 */
function findFirstCommentableLine(
	rows: readonly DiffRow[],
	startIndex: number,
): {
	readonly side: Side;
	readonly lineNo: number;
	readonly rowIndex: number;
} | null {
	const extract = (
		row: DiffRow | undefined,
	): {
		readonly side: Side;
		readonly lineNo: number;
		readonly rowIndex: number;
	} | null => {
		if (row?.kind === "line") {
			if (row.line.newNo !== undefined) {
				return {
					side: "work",
					lineNo: row.line.newNo,
					rowIndex: row.codeIndex,
				};
			}
			if (row.line.oldNo !== undefined) {
				return {
					side: "base",
					lineNo: row.line.oldNo,
					rowIndex: row.codeIndex,
				};
			}
		} else if (row?.kind === "split-line") {
			if (row.pair.right?.line.newNo !== undefined) {
				return {
					side: "work",
					lineNo: row.pair.right.line.newNo,
					rowIndex: row.pair.right.codeIndex,
				};
			}
			if (row.pair.left?.line.oldNo !== undefined) {
				return {
					side: "base",
					lineNo: row.pair.left.line.oldNo,
					rowIndex: row.pair.left.codeIndex,
				};
			}
		}
		return null;
	};

	for (let i = Math.max(0, startIndex); i < rows.length; i += 1) {
		const found = extract(rows[i]);
		if (found !== null) {
			return found;
		}
	}
	for (let i = 0; i < Math.min(startIndex, rows.length); i += 1) {
		const found = extract(rows[i]);
		if (found !== null) {
			return found;
		}
	}
	return null;
}
