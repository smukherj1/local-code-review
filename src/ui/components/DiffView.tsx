import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useMemo, useRef, useState } from "react";
import type { DiffLine, FileDiff, Hunk } from "../../shared/index.js";
import {
	detectLanguage,
	highlightFile,
	type TokenLine,
} from "../highlight/index.js";
import styles from "./DiffView.module.css";

/** Supported diff presentation layouts (`"split"` is added in M15). */
export type DiffLayout = "unified";

/** Props for `<DiffView>`. */
export type DiffViewProps = {
	/** Parsed diff for the single file currently selected in the sidebar. */
	readonly file: FileDiff;
	/** Diff layout mode (`"unified"`). */
	readonly layout: DiffLayout;
};

/** Flattened virtualized row representing either a hunk header or a diff line. */
type DiffRow =
	| {
			/** Row kind for a unified hunk header (`@@ ... @@`). */
			readonly kind: "hunk-header";
			/** Formatted unified hunk header text. */
			readonly text: string;
	  }
	| {
			/** Row kind for an individual context, added, or deleted diff line. */
			readonly kind: "line";
			/** 0-based index into the flattened code lines array for syntax token lookup. */
			readonly codeIndex: number;
			/** Underlying `DiffLine` data from the hunk. */
			readonly line: DiffLine;
	  };

/** Fixed pixel height of each rendered diff row for TanStack Virtual estimation. */
const ROW_HEIGHT_PX = 22;

/** Number of extra rows rendered above and below the viewport for smooth scrolling. */
const VIRTUAL_OVERSCAN = 10;

/** Fallback viewport rect used before ResizeObserver fires (and in headless DOM tests). */
const INITIAL_VIEWPORT_RECT = { width: 800, height: 600 };

/**
 * Virtualised single-file diff viewer built on TanStack Virtual.
 *
 * Renders unified hunk headers and lines with old/new line numbers, add/delete/context markers,
 * and lazy Shiki syntax highlighting mapped to CSS Module token classes.
 *
 * @param props - File diff to render and layout mode.
 */
export function DiffView({ file, layout }: DiffViewProps) {
	const scrollRef = useRef<HTMLDivElement | null>(null);

	const { rows, codeText } = useMemo(
		() => flattenHunks(file.hunks),
		[file.hunks],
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
		estimateSize: () => ROW_HEIGHT_PX,
		overscan: VIRTUAL_OVERSCAN,
		initialRect: INITIAL_VIEWPORT_RECT,
	});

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
				<span className={styles.statusBadge}>{file.status}</span>
			</header>

			{rows.length === 0 ? (
				<div className={styles.empty}>No line changes to display.</div>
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
							return renderDiffRow(row, virtualRow.start, tokens);
						})}
					</div>
				</div>
			)}
		</section>
	);
}

/**
 * Flattens a file's hunks into a linear row list and a newline-joined code string for highlighting.
 */
function flattenHunks(hunks: readonly Hunk[]): {
	rows: DiffRow[];
	codeText: string;
} {
	const rows: DiffRow[] = [];
	const codeLines: string[] = [];

	for (const hunk of hunks) {
		rows.push({
			kind: "hunk-header",
			text: formatHunkHeader(hunk),
		});
		for (const line of hunk.lines) {
			const codeIndex = codeLines.length;
			codeLines.push(line.text);
			rows.push({ kind: "line", codeIndex, line });
		}
	}

	return { rows, codeText: codeLines.join("\n") };
}

/**
 * Formats a unified diff hunk header (`@@ -oldStart,oldLines +newStart,newLines @@ header`).
 */
function formatHunkHeader(hunk: Hunk): string {
	const baseHeader = `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`;
	return hunk.header.length > 0 ? `${baseHeader} ${hunk.header}` : baseHeader;
}

/**
 * Renders one virtualized diff row (either a hunk header or a line with line numbers and tokens).
 */
function renderDiffRow(
	row: DiffRow,
	offsetY: number,
	tokens: readonly TokenLine[] | null,
) {
	if (row.kind === "hunk-header") {
		return (
			<div
				key={`hunk-${offsetY}`}
				className={styles.hunkHeader}
				data-row-kind="hunk-header"
				style={{ transform: `translateY(${offsetY}px)` }}
			>
				{row.text}
			</div>
		);
	}

	const { line, codeIndex } = row;
	const rowClass = getLineRowClass(line.kind);
	const marker = getLineMarker(line.kind);
	const lineTokens = tokens?.[codeIndex];

	return (
		<div
			key={`line-${codeIndex}`}
			className={`${styles.row} ${rowClass}`}
			data-row-kind={line.kind}
			data-old-line={line.oldNo ?? ""}
			data-new-line={line.newNo ?? ""}
			style={{ transform: `translateY(${offsetY}px)` }}
		>
			<span className={styles.lineNumber} data-testid="old-line-no">
				{line.oldNo ?? ""}
			</span>
			<span className={styles.lineNumber} data-testid="new-line-no">
				{line.newNo ?? ""}
			</span>
			<span className={styles.marker} data-testid="line-marker">
				{marker}
			</span>
			<span className={styles.code}>
				{lineTokens !== undefined ? renderTokens(lineTokens) : line.text}
			</span>
		</div>
	);
}

/**
 * Renders a `TokenLine` as React `<span>` elements using CSS Module classes only.
 */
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
