import { type FormEvent, type KeyboardEvent, useState } from "react";
import {
	ANCHOR_CONTEXT_LINES,
	type CreateThreadRequest,
	type FileDiff,
	type Side,
} from "../../shared/index.js";
import styles from "./Composer.module.css";

/** Target configuration for creating a Line Thread from the loaded diff. */
export type LineComposerTarget = {
	/** Discriminator for a Line Thread composer. */
	readonly kind: "line";
	/** Base SHA of the currently loaded diff. */
	readonly base: string;
	/** File diff from which the snapshot and surrounding context lines are captured (T3). */
	readonly file: FileDiff;
	/** Diff side (`"base"` or `"work"`) where the selection was made. */
	readonly side: Side;
	/** 1-based inclusive start line number on `side`. */
	readonly start: number;
	/** 1-based inclusive end line number on `side` (`>= start`). */
	readonly end: number;
};

/** Target configuration for creating a Workspace Thread. */
export type WorkspaceComposerTarget = {
	/** Discriminator for a Workspace Thread composer. */
	readonly kind: "workspace";
	/** Optional Base SHA of the currently loaded diff to pin if this starts the Review. */
	readonly base?: string;
};

/** Props for `<Composer>`. */
export type ComposerProps = {
	/** Describes whether the composer creates a Line Thread or a Workspace Thread. */
	readonly target: LineComposerTarget | WorkspaceComposerTarget;
	/** Invoked with the fully populated `CreateThreadRequest` when the Reviewer submits. */
	readonly onSubmit: (request: CreateThreadRequest) => void | Promise<void>;
	/** Invoked when the Reviewer cancels composing. */
	readonly onCancel: () => void;
	/** Disables controls while the creation mutation is in flight. */
	readonly isSubmitting?: boolean;
	/** Optional error message shown below the composer. */
	readonly error?: string | null;
};

/** Extracted T3 anchor lines and Base path computed from a loaded `FileDiff`. */
export type ExtractedLineAnchor = {
	/** File path in Base (`null` for newly added files, `oldPath` for renames). */
	readonly basePath: string | null;
	/** Exact anchored lines (`start..end`) from the loaded diff. */
	readonly snapshot: readonly string[];
	/** Up to `ANCHOR_CONTEXT_LINES` lines immediately before `start`. */
	readonly contextBefore: readonly string[];
	/** Up to `ANCHOR_CONTEXT_LINES` lines immediately after `end`. */
	readonly contextAfter: readonly string[];
};

/**
 * Extracts the T3 line snapshot, surrounding context lines, and `basePath` for a selected
 * range `(side, start..end)` from a loaded `FileDiff`.
 *
 * @param file - Loaded file diff containing hunks.
 * @param side - Diff side (`"base"` or `"work"`) to read line numbers from.
 * @param start - 1-based inclusive start line number.
 * @param end - 1-based inclusive end line number.
 * @returns Captured snapshot, up to 3 lines of before/after context, and `basePath`.
 */
export function extractLineAnchor(
	file: FileDiff,
	side: Side,
	start: number,
	end: number,
): ExtractedLineAnchor {
	const linesByNo = indexSideLines(file, side);

	const snapshot: string[] = [];
	for (let lineNo = start; lineNo <= end; lineNo += 1) {
		const text = linesByNo.get(lineNo);
		if (text !== undefined) {
			snapshot.push(text);
		}
	}

	const contextBefore: string[] = [];
	for (
		let lineNo = start - 1;
		lineNo >= Math.max(1, start - ANCHOR_CONTEXT_LINES);
		lineNo -= 1
	) {
		const text = linesByNo.get(lineNo);
		if (text === undefined) {
			break;
		}
		contextBefore.push(text);
	}
	contextBefore.reverse();

	const contextAfter: string[] = [];
	for (
		let lineNo = end + 1;
		lineNo <= end + ANCHOR_CONTEXT_LINES;
		lineNo += 1
	) {
		const text = linesByNo.get(lineNo);
		if (text === undefined) {
			break;
		}
		contextAfter.push(text);
	}

	const basePath = resolveBasePath(file);
	return { basePath, snapshot, contextBefore, contextAfter };
}

/**
 * Draft Thread composer for either a Line Thread (with T3 snapshot/context extraction)
 * or a Workspace Thread.
 *
 * @param props - Target anchor, submission handler, cancel handler, and submission state.
 */
export function Composer({
	target,
	onSubmit,
	onCancel,
	isSubmitting = false,
	error = null,
}: ComposerProps) {
	const [body, setBody] = useState("");
	const trimmedBody = body.trim();
	const canSubmit = trimmedBody.length > 0 && !isSubmitting;

	const submitDraft = (): void => {
		if (!canSubmit) {
			return;
		}
		const request = buildCreateThreadRequest(target, trimmedBody);
		void onSubmit(request);
	};

	const handleFormSubmit = (event: FormEvent<HTMLFormElement>): void => {
		event.preventDefault();
		submitDraft();
	};

	const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
		if (event.key === "Escape") {
			event.preventDefault();
			onCancel();
			return;
		}
		if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
			event.preventDefault();
			submitDraft();
		}
	};

	return (
		<form
			className={styles.composer}
			onSubmit={handleFormSubmit}
			data-testid="thread-composer"
		>
			<div className={styles.header}>
				<span className={styles.targetLabel}>{formatTargetLabel(target)}</span>
			</div>

			<textarea
				className={styles.textarea}
				value={body}
				onChange={(event) => setBody(event.target.value)}
				onKeyDown={handleKeyDown}
				placeholder="Write a review comment (Markdown supported)…"
				rows={3}
				disabled={isSubmitting}
				aria-label="Comment body"
			/>

			{error !== null && (
				<div className={styles.error} role="alert">
					{error}
				</div>
			)}

			<div className={styles.actions}>
				<button
					type="button"
					className={styles.cancelButton}
					onClick={onCancel}
					disabled={isSubmitting}
				>
					Cancel
				</button>
				<button
					type="submit"
					className={styles.submitButton}
					disabled={!canSubmit}
				>
					{isSubmitting ? "Adding…" : "Add Draft"}
				</button>
			</div>
		</form>
	);
}

/** Builds a `Map<lineNo, text>` for all lines visible on the requested side of `file`. */
function indexSideLines(file: FileDiff, side: Side): Map<number, string> {
	const map = new Map<number, string>();
	for (const hunk of file.hunks) {
		for (const line of hunk.lines) {
			const lineNo = side === "base" ? line.oldNo : line.newNo;
			if (lineNo !== undefined) {
				map.set(lineNo, line.text);
			}
		}
	}
	return map;
}

/** Resolves the file's path in Base (`null` for added files, `oldPath` for renames). */
function resolveBasePath(file: FileDiff): string | null {
	if (file.status === "added") {
		return null;
	}
	if (file.status === "renamed") {
		return file.oldPath ?? file.path;
	}
	return file.path;
}

/** Builds the `CreateThreadRequest` payload from the composer target and comment body. */
function buildCreateThreadRequest(
	target: LineComposerTarget | WorkspaceComposerTarget,
	body: string,
): CreateThreadRequest {
	if (target.kind === "workspace") {
		return {
			kind: "workspace",
			base: target.base,
			body,
		};
	}

	const extracted = extractLineAnchor(
		target.file,
		target.side,
		target.start,
		target.end,
	);
	return {
		kind: "line",
		base: target.base,
		path: target.file.path,
		basePath: extracted.basePath,
		side: target.side,
		start: target.start,
		end: target.end,
		snapshot: [...extracted.snapshot],
		contextBefore: [...extracted.contextBefore],
		contextAfter: [...extracted.contextAfter],
		body,
	};
}

/** Formats a short human-readable header label describing what the composer is anchored to. */
function formatTargetLabel(
	target: LineComposerTarget | WorkspaceComposerTarget,
): string {
	if (target.kind === "workspace") {
		return "New Workspace Thread";
	}
	const range =
		target.start === target.end
			? `L${target.start}`
			: `L${target.start}–L${target.end}`;
	const sideLabel = target.side === "base" ? "base" : "work";
	return `Comment on ${target.file.path} (${sideLabel} ${range})`;
}
