import type {
	AuthorPendingResponse,
	AuthorThread,
	AuthorThreadCode,
	CommentDto,
	TodoEmptyReason,
} from "../shared/index.js";

/**
 * Human- and LLM-readable explanations for each `TodoEmptyReason` (P2, R5).
 */
const EMPTY_REASON_MESSAGES: Readonly<Record<TodoEmptyReason, string>> = {
	"no-active-review": "No active Review in this Workspace.",
	"nothing-submitted": "Nothing has been Submitted yet in the active Review.",
	"all-resolved": "All Threads in the active Review are Resolved.",
	"all-waiting-on-reviewer": "All Open Threads are waiting on the Reviewer.",
};

/**
 * Formats a `GET agent/pending` response into plain text for an LLM or human reader (P2).
 *
 * When the list is empty, prints a clear explanation of the reason (`no-active-review`,
 * `nothing-submitted`, `all-resolved`, or `all-waiting-on-reviewer`). When items are
 * present, formats each Thread with its id, anchor, code or Outdated snapshot, and full
 * Comment history.
 *
 * @param response - Validated `AuthorPendingResponse` from the server.
 * @returns Plain-text representation ending with a newline.
 */
export function formatPending(response: AuthorPendingResponse): string {
	if (response.kind === "empty") {
		return `${EMPTY_REASON_MESSAGES[response.reason]}\n`;
	}
	return `${response.threads.map((thread) => formatThread(thread).trimEnd()).join("\n\n---\n\n")}\n`;
}

/**
 * Formats one `AuthorThread` into plain text for an LLM or human reader (P2).
 *
 * Includes the Thread id, anchor (`workspace` or `path:start[-end]`), status and waiting-on
 * state, code excerpt with 1-based line numbers (or an Outdated notice with the original
 * snapshot), and the chronological submitted Comment history (preserving Markdown verbatim).
 *
 * @param thread - Validated `AuthorThread` from the server.
 * @returns Plain-text representation ending with a newline.
 */
export function formatThread(thread: AuthorThread): string {
	const sections: string[] = [formatHeader(thread)];

	if (thread.code !== null) {
		sections.push(formatCodeSection(thread, thread.code));
	}

	sections.push(formatCommentsSection(thread.comments));
	return `${sections.join("\n\n")}\n`;
}

/**
 * Formats the single-line header identifying a Thread, its anchor, status, and waiting-on role.
 */
function formatHeader(thread: AuthorThread): string {
	const anchorLabel =
		thread.anchor === "workspace"
			? "workspace"
			: formatLineAnchor(
					thread.anchor.path,
					thread.anchor.side,
					thread.anchor.start,
					thread.anchor.end,
				);
	const waitingSuffix =
		thread.waitingOn === null ? "" : `, waiting on ${thread.waitingOn}`;
	const outdatedSuffix = thread.outdated ? " [OUTDATED]" : "";
	return `Thread #${thread.id} [${anchorLabel}] (${thread.status}${waitingSuffix})${outdatedSuffix}`;
}

/**
 * Formats a Line Thread's anchor as `path:line` or `path:start-end`, tagging Base-side anchors.
 */
function formatLineAnchor(
	filePath: string,
	side: "base" | "work",
	start: number,
	end: number,
): string {
	const range =
		start === end ? `${filePath}:${start}` : `${filePath}:${start}-${end}`;
	return side === "base" ? `${range} (base)` : range;
}

/**
 * Formats either the current code with line numbers or the Outdated note with its snapshot.
 */
function formatCodeSection(
	thread: AuthorThread,
	code: AuthorThreadCode,
): string {
	if ("snapshot" in code) {
		const lines = code.snapshot.map((line) => `  | ${line}`);
		return [
			"Outdated: anchored lines were not found in the current file. Original snapshot:",
			...lines,
		].join("\n");
	}

	const startLine = thread.anchor === "workspace" ? 1 : thread.anchor.start;
	const endLine = thread.anchor === "workspace" ? 1 : thread.anchor.end;
	const beforeStart = startLine - code.before.length;
	const maxLineNumber = endLine + code.after.length;
	const width = String(Math.max(1, maxLineNumber)).length;

	const formatted: string[] = [];
	for (let i = 0; i < code.before.length; i++) {
		formatted.push(
			formatNumberedLine(beforeStart + i, width, " ", code.before[i] ?? ""),
		);
	}
	for (let i = 0; i < code.lines.length; i++) {
		formatted.push(
			formatNumberedLine(startLine + i, width, ">", code.lines[i] ?? ""),
		);
	}
	for (let i = 0; i < code.after.length; i++) {
		formatted.push(
			formatNumberedLine(endLine + 1 + i, width, " ", code.after[i] ?? ""),
		);
	}

	return formatted.join("\n");
}

/**
 * Formats one code line with a marker (`>` for anchored lines, space for context) and aligned line number.
 */
function formatNumberedLine(
	lineNumber: number,
	width: number,
	marker: ">" | " ",
	text: string,
): string {
	return `${marker} ${String(lineNumber).padStart(width, " ")} | ${text}`;
}

/**
 * Formats the submitted Comment history, preserving Markdown bodies (including fenced code) verbatim.
 */
function formatCommentsSection(comments: readonly CommentDto[]): string {
	if (comments.length === 0) {
		return "Comments: (none)";
	}

	const entries = comments.map((comment) => {
		const speaker = formatSpeaker(comment);
		return `${speaker}:\n${comment.body}`;
	});
	return `Comments:\n\n${entries.join("\n\n")}`;
}

/**
 * Formats the speaker label for one Comment (`reviewer` or `author (<label>)`).
 */
function formatSpeaker(comment: CommentDto): string {
	if (comment.role === "reviewer") {
		return "[reviewer]";
	}
	return comment.label === null ? "[author]" : `[author: ${comment.label}]`;
}
