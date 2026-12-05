import type { MouseEvent } from "react";
import type { DiffLine, Side } from "../../shared/index.js";
import styles from "./LineGutter.module.css";

/** Active single-side line range selection in a file diff. */
export type LineSelection = {
	/** Diff side (`"base"` or `"work"`) where the selection started and stays pinned. */
	readonly side: Side;
	/** 1-based line number where the selection started (anchor for shift-click extension). */
	readonly anchorLine: number;
	/** Index of the anchor line in the file's flattened diff-line list. */
	readonly anchorRowIndex: number;
	/** 1-based inclusive start line number of the selected range. */
	readonly start: number;
	/** 1-based inclusive end line number of the selected range (`>= start`). */
	readonly end: number;
};

/** Click event payload emitted by `<LineGutter>`. */
export type LineGutterClick = {
	/** Side of the gutter cell that was clicked. */
	readonly side: Side;
	/** 1-based line number of the clicked cell on `side`. */
	readonly lineNo: number;
	/** Index of this line in the file's flattened diff-line list. */
	readonly rowIndex: number;
	/** True when the Shift key was held during the click. */
	readonly shiftKey: boolean;
};

/** Props for `<LineGutter>`. */
export type LineGutterProps = {
	/** Diff line data providing optional `oldNo` (`"base"`) and `newNo` (`"work"`). */
	readonly line: DiffLine;
	/** Index of this line in the file's flattened diff-line list. */
	readonly rowIndex: number;
	/** Currently active selection, if any, used to highlight selected gutter cells. */
	readonly selection: LineSelection | null;
	/** Called when the Reviewer clicks a populated line number cell. */
	readonly onLineClick: (click: LineGutterClick) => void;
};

/**
 * Computes the next single-side `LineSelection` after a gutter click or shift-click.
 *
 * A plain click starts a 1-line selection on the clicked side. A shift-click extends the
 * existing selection while staying pinned to `current.side`: if the clicked row has no line
 * on `current.side` (e.g. shift-clicking from a deleted line onto an added line), the range
 * snaps to the lines on `current.side` spanned between the anchor row and the clicked row.
 *
 * @param current - Existing selection, or `null` when none is active.
 * @param click - Gutter click event metadata.
 * @param diffLines - Flattened list of all `DiffLine` entries in the file in display order.
 * @returns The updated `LineSelection`.
 */
export function computeLineSelection(
	current: LineSelection | null,
	click: LineGutterClick,
	diffLines: readonly DiffLine[],
): LineSelection {
	if (!click.shiftKey || current === null) {
		return {
			side: click.side,
			anchorLine: click.lineNo,
			anchorRowIndex: click.rowIndex,
			start: click.lineNo,
			end: click.lineNo,
		};
	}

	const pinnedSide = current.side;
	const lowIndex = Math.min(current.anchorRowIndex, click.rowIndex);
	const highIndex = Math.max(current.anchorRowIndex, click.rowIndex);

	let minLine = current.anchorLine;
	let maxLine = current.anchorLine;

	for (let idx = lowIndex; idx <= highIndex; idx += 1) {
		const rowLine = diffLines[idx];
		if (rowLine === undefined) {
			continue;
		}
		const sideLineNo = pinnedSide === "base" ? rowLine.oldNo : rowLine.newNo;
		if (sideLineNo !== undefined) {
			if (sideLineNo < minLine) {
				minLine = sideLineNo;
			}
			if (sideLineNo > maxLine) {
				maxLine = sideLineNo;
			}
		}
	}

	return {
		side: pinnedSide,
		anchorLine: current.anchorLine,
		anchorRowIndex: current.anchorRowIndex,
		start: minLine,
		end: maxLine,
	};
}

/**
 * Clickable old/new line-number gutter cells for one diff line row.
 *
 * Clicking a line number selects that line on its side; shift-clicking extends the range
 * on the side where the selection started.
 *
 * @param props - Line metadata, selection state, and click callback.
 */
export function LineGutter({
	line,
	rowIndex,
	selection,
	onLineClick,
}: LineGutterProps) {
	const oldSelected = isLineSelected(selection, "base", line.oldNo);
	const newSelected = isLineSelected(selection, "work", line.newNo);

	const handleCellClick = (
		event: MouseEvent<HTMLButtonElement>,
		side: Side,
		lineNo: number,
	): void => {
		onLineClick({
			side,
			lineNo,
			rowIndex,
			shiftKey: event.shiftKey,
		});
	};

	return (
		<>
			{line.oldNo !== undefined ? (
				<button
					type="button"
					className={`${styles.cell} ${styles.clickable} ${oldSelected ? styles.selected : ""}`}
					data-testid="old-line-no"
					data-side="base"
					aria-label={`Comment on base line ${line.oldNo}`}
					onClick={(event) =>
						handleCellClick(event, "base", line.oldNo as number)
					}
				>
					{line.oldNo}
				</button>
			) : (
				<span className={styles.cell} data-testid="old-line-no" />
			)}

			{line.newNo !== undefined ? (
				<button
					type="button"
					className={`${styles.cell} ${styles.clickable} ${newSelected ? styles.selected : ""}`}
					data-testid="new-line-no"
					data-side="work"
					aria-label={`Comment on work line ${line.newNo}`}
					onClick={(event) =>
						handleCellClick(event, "work", line.newNo as number)
					}
				>
					{line.newNo}
				</button>
			) : (
				<span className={styles.cell} data-testid="new-line-no" />
			)}
		</>
	);
}

/** Returns whether `(side, lineNo)` falls inside the active `selection`. */
function isLineSelected(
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
