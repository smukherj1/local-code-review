import type { ReviewComment } from "../store/index.js";

/** Plain-text output emitted when `lcr list` matches zero Comments (C3). */
const EMPTY_LIST_MESSAGE = "No open review comments.\n";

/**
 * Formats a Comment's minimal Pointer (`path:line`, `path:start-end`, with ` (before)` suffix
 * on the Before Side) without embedding source code (C2).
 *
 * @param comment - Comment whose Pointer should be rendered.
 * @returns Compact Pointer string.
 */
export function formatPointer(
	comment: Pick<ReviewComment, "path" | "side" | "startLine" | "endLine">,
): string {
	const range =
		comment.startLine === comment.endLine
			? `${comment.startLine}`
			: `${comment.startLine}-${comment.endLine}`;
	const sideSuffix = comment.side === "before" ? " (before)" : "";
	return `${comment.path}:${range}${sideSuffix}`;
}

/**
 * Renders a list of Comments in plain-text format optimized for minimal Author context (C2, C3).
 *
 * @param comments - Matching Comments to format.
 * @returns Formatted text ending with a newline.
 */
export function formatCommentListText(
	comments: readonly ReviewComment[],
): string {
	if (comments.length === 0) {
		return EMPTY_LIST_MESSAGE;
	}

	const blocks = comments.map(
		(comment) => `#${comment.id} ${formatPointer(comment)}\n${comment.body}`,
	);
	return `${blocks.join("\n\n")}\n`;
}

/**
 * Renders a list of Comments as a JSON array with a trailing newline (C1).
 *
 * @param comments - Matching Comments to serialize.
 * @returns Pretty-printed JSON array string.
 */
export function formatCommentListJson(
	comments: readonly ReviewComment[],
): string {
	return `${JSON.stringify(comments, null, 2)}\n`;
}
