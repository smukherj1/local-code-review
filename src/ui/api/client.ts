import {
	type AddCommentRequest,
	API_PREFIX,
	type CommentDto,
	type CompleteReviewRequest,
	type CompleteReviewResponse,
	type CreateThreadRequest,
	type DeleteCommentResponse,
	type DiffFileResponse,
	type DiffResponse,
	type EditCommentRequest,
	ErrorBody,
	type ErrorCode,
	type FileContentResponse,
	type ReviewerStateResponse,
	type SetPendingStatusRequest,
	type Side,
	type SubmitResponse,
	type ThreadDto,
	type TreeResponse,
} from "../../shared/index.js";

/** Base path for all cookie-authenticated Reviewer HTTP routes. */
const UI_API_PREFIX = `${API_PREFIX}/ui`;

/** Optional structured error details attached to a `UiApiError`. */
export type UiApiErrorOptions = ErrorOptions & {
	/** Open Thread ids returned with `409 open-threads` responses (R3). */
	readonly openThreadIds?: readonly number[];
	/** Unsubmitted Draft count returned with `409 open-threads` responses (R3). */
	readonly draftCount?: number;
};

/**
 * Structured error thrown when a UI API request fails or returns a non-2xx status.
 */
export class UiApiError extends Error {
	/** HTTP status code returned by the server, or `0` for network/transport failures. */
	readonly status: number;
	/** Closed server error code when the response carried a structured error body, or `null`. */
	readonly code: ErrorCode | null;
	/** Open Thread ids returned on `409 open-threads` responses, if present. */
	readonly openThreadIds?: readonly number[];
	/** Unsubmitted Draft count returned on `409 open-threads` responses, if present. */
	readonly draftCount?: number;

	/**
	 * Creates a `UiApiError` with HTTP status and optional server `ErrorCode`.
	 *
	 * @param message - Human-readable description including what operation was attempted.
	 * @param status - HTTP status code, or `0` on transport failure.
	 * @param code - Parsed server `ErrorCode`, or `null` if unavailable.
	 * @param options - Optional standard `ErrorOptions` and structured error details.
	 */
	constructor(
		message: string,
		status: number,
		code: ErrorCode | null,
		options?: UiApiErrorOptions,
	) {
		super(message, options);
		this.name = "UiApiError";
		this.status = status;
		this.code = code;
		this.openThreadIds = options?.openThreadIds;
		this.draftCount = options?.draftCount;
	}
}

/**
 * Fetches the active Review state, Threads, and Reviewer waiting-on count (`GET ui/state`).
 *
 * @param signal - Optional abort signal passed through to `fetch`.
 * @returns Parsed `ReviewerStateResponse` from the server.
 * @throws {UiApiError} When the network request fails or the server returns a non-2xx status.
 */
export function fetchReviewState(
	signal?: AbortSignal,
): Promise<ReviewerStateResponse> {
	return requestUiJson<ReviewerStateResponse>(
		`${UI_API_PREFIX}/state`,
		"GET",
		"load review state",
		{ signal },
	);
}

/**
 * Syncs the working tree and fetches the current snapshot diff (`GET ui/diff`).
 *
 * @param signal - Optional abort signal passed through to `fetch`.
 * @returns Parsed `DiffResponse` containing Base, snapshot id, file diffs, and Thread positions.
 * @throws {UiApiError} When the network request fails or the server returns a non-2xx status.
 */
export function fetchDiff(signal?: AbortSignal): Promise<DiffResponse> {
	return requestUiJson<DiffResponse>(
		`${UI_API_PREFIX}/diff`,
		"GET",
		"load diff",
		{ signal },
	);
}

/**
 * Fetches full unified diff hunks for a single collapsed file from a snapshot (`GET ui/diff/file`).
 *
 * @param snapshot - Snapshot tree SHA from the loaded diff.
 * @param path - Workspace-relative path of the collapsed file.
 * @param signal - Optional abort signal passed through to `fetch`.
 * @returns Parsed `DiffFileResponse` containing the file's resolved reviewability and hunks.
 * @throws {UiApiError} When the network request fails or the server returns a non-2xx status.
 */
export function fetchDiffFile(
	snapshot: string,
	path: string,
	signal?: AbortSignal,
): Promise<DiffFileResponse> {
	const params = new URLSearchParams({ snapshot, path });
	return requestUiJson<DiffFileResponse>(
		`${UI_API_PREFIX}/diff/file?${params.toString()}`,
		"GET",
		`load diff for "${path}"`,
		{ signal },
	);
}

/**
 * Fetches full file content for one path from a specific Base or snapshot tree (`GET ui/file`).
 *
 * @param snapshot - Snapshot tree SHA from the loaded diff.
 * @param path - Workspace-relative file path to read.
 * @param side - Diff side (`"base"` or `"work"`) to read from.
 * @param signal - Optional abort signal passed through to `fetch`.
 * @param force - When `true`, sends `force=1` to bypass large-file limits (D4).
 * @returns Parsed `FileContentResponse` (`text`, `binary`, `too-large`, or `missing`).
 * @throws {UiApiError} When the network request fails or the server returns a non-2xx status.
 */
export function fetchFile(
	snapshot: string,
	path: string,
	side: Side,
	signal?: AbortSignal,
	force?: boolean,
): Promise<FileContentResponse> {
	const params = new URLSearchParams({ snapshot, path, side });
	if (force === true) {
		params.set("force", "1");
	}
	return requestUiJson<FileContentResponse>(
		`${UI_API_PREFIX}/file?${params.toString()}`,
		"GET",
		`load file "${path}" (${side})`,
		{ signal },
	);
}

/**
 * Fetches the full list of workspace-relative file paths in a frozen snapshot tree (`GET ui/tree`).
 *
 * @param snapshot - Snapshot tree SHA from the loaded diff.
 * @param signal - Optional abort signal passed through to `fetch`.
 * @returns Parsed `TreeResponse` listing tracked and untracked non-ignored files.
 * @throws {UiApiError} When the network request fails or the server returns a non-2xx status.
 */
export function fetchTree(
	snapshot: string,
	signal?: AbortSignal,
): Promise<TreeResponse> {
	const params = new URLSearchParams({ snapshot });
	return requestUiJson<TreeResponse>(
		`${UI_API_PREFIX}/tree?${params.toString()}`,
		"GET",
		"load workspace file tree",
		{ signal },
	);
}

/**
 * Creates a new Line or Workspace Thread with an opening Draft Comment (`POST ui/threads`).
 *
 * @param request - Line or Workspace Thread creation payload.
 * @returns The newly created `ThreadDto`.
 * @throws {UiApiError} When the request fails or the server rejects it (e.g. `base-missing`).
 */
export function createThread(request: CreateThreadRequest): Promise<ThreadDto> {
	return requestUiJson<ThreadDto>(
		`${UI_API_PREFIX}/threads`,
		"POST",
		"create thread",
		{ body: request },
	);
}

/**
 * Adds a Reviewer Draft reply Comment to an existing Thread (`POST ui/threads/:id/comments`).
 *
 * @param threadId - Numeric sequence identifier of the target Thread.
 * @param request - Markdown body for the Draft reply.
 * @returns The newly created `CommentDto`.
 * @throws {UiApiError} When the request fails or the Thread does not exist.
 */
export function addComment(
	threadId: number,
	request: AddCommentRequest,
): Promise<CommentDto> {
	return requestUiJson<CommentDto>(
		`${UI_API_PREFIX}/threads/${threadId}/comments`,
		"POST",
		`reply to thread #${threadId}`,
		{ body: request },
	);
}

/**
 * Edits an unsubmitted Reviewer Draft Comment (`PATCH ui/comments/:id`).
 *
 * @param commentId - ULID of the Draft Comment to edit.
 * @param request - Replacement Markdown body.
 * @returns The updated `CommentDto`.
 * @throws {UiApiError} When the Comment is not found or is already submitted (`invalid-state`).
 */
export function editComment(
	commentId: string,
	request: EditCommentRequest,
): Promise<CommentDto> {
	return requestUiJson<CommentDto>(
		`${UI_API_PREFIX}/comments/${encodeURIComponent(commentId)}`,
		"PATCH",
		"edit draft comment",
		{ body: request },
	);
}

/**
 * Deletes an unsubmitted Reviewer Draft Comment (`DELETE ui/comments/:id`).
 *
 * May also delete the Thread or discard an unsubmitted Review per R2 lifecycle rules.
 *
 * @param commentId - ULID of the Draft Comment to delete.
 * @returns Deletion outcome (`delete-comment`, `delete-thread`, or `discard-review`).
 * @throws {UiApiError} When the Comment is not found or is already submitted (`invalid-state`).
 */
export function deleteComment(
	commentId: string,
): Promise<DeleteCommentResponse> {
	return requestUiJson<DeleteCommentResponse>(
		`${UI_API_PREFIX}/comments/${encodeURIComponent(commentId)}`,
		"DELETE",
		"delete draft comment",
	);
}

/**
 * Submits all pending Reviewer Drafts and pending status changes (`POST ui/submit`).
 *
 * @returns Summary of the committed Submission batch.
 * @throws {UiApiError} When no active Review exists or the request fails.
 */
export function submitReview(): Promise<SubmitResponse> {
	return requestUiJson<SubmitResponse>(
		`${UI_API_PREFIX}/submit`,
		"POST",
		"submit review",
	);
}

/**
 * Drafts a pending `"resolve"` or `"reopen"` status change on a submitted Thread
 * (`PUT ui/threads/:id/pending-status`).
 *
 * @param threadId - Numeric sequence identifier of the target Thread.
 * @param request - `{ change: "resolve" | "reopen" }`.
 * @returns The updated `ThreadDto`.
 * @throws {UiApiError} When the Thread is missing, never submitted, or already in the target state.
 */
export function setPendingStatus(
	threadId: number,
	request: SetPendingStatusRequest,
): Promise<ThreadDto> {
	return requestUiJson<ThreadDto>(
		`${UI_API_PREFIX}/threads/${threadId}/pending-status`,
		"PUT",
		`update pending status for thread #${threadId}`,
		{ body: request },
	);
}

/**
 * Clears a drafted pending status change on a Thread (`DELETE ui/threads/:id/pending-status`).
 *
 * @param threadId - Numeric sequence identifier of the target Thread.
 * @returns The updated `ThreadDto` with `pendingStatus: null`.
 * @throws {UiApiError} When the Thread does not exist in the active Review.
 */
export function clearPendingStatus(threadId: number): Promise<ThreadDto> {
	return requestUiJson<ThreadDto>(
		`${UI_API_PREFIX}/threads/${threadId}/pending-status`,
		"DELETE",
		`undo pending status for thread #${threadId}`,
	);
}

/**
 * Completes the active Review (`POST ui/review/complete`).
 *
 * When Open Threads remain and `request.confirm` is `false`, throws `UiApiError` with
 * `code === "open-threads"`, `openThreadIds`, and `draftCount` (R3).
 *
 * @param request - `{ confirm: boolean }`.
 * @returns `{ reviewId, completedAt }` for the newly Completed Review.
 * @throws {UiApiError} When no Review is active or confirmation is required for Open Threads.
 */
export function completeReview(
	request: CompleteReviewRequest,
): Promise<CompleteReviewResponse> {
	return requestUiJson<CompleteReviewResponse>(
		`${UI_API_PREFIX}/review/complete`,
		"POST",
		"complete review",
		{ body: request },
	);
}

/**
 * Executes a same-origin JSON request against a `ui/*` endpoint and decodes errors.
 */
async function requestUiJson<T>(
	url: string,
	method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
	action: string,
	options?: { readonly body?: unknown; readonly signal?: AbortSignal },
): Promise<T> {
	const headers: Record<string, string> = { Accept: "application/json" };
	let serializedBody: string | undefined;
	if (options?.body !== undefined) {
		headers["Content-Type"] = "application/json";
		serializedBody = JSON.stringify(options.body);
	}

	let response: Response;
	try {
		response = await fetch(url, {
			method,
			credentials: "same-origin",
			headers,
			body: serializedBody,
			signal: options?.signal,
		});
	} catch (cause) {
		throw new UiApiError(`Failed to ${action}: network error.`, 0, null, {
			cause,
		});
	}

	if (!response.ok) {
		throw await buildHttpError(response, action);
	}

	try {
		return (await response.json()) as T;
	} catch (cause) {
		throw new UiApiError(
			`Failed to ${action}: invalid JSON response.`,
			response.status,
			null,
			{ cause },
		);
	}
}

/**
 * Builds a `UiApiError` from a non-2xx HTTP response, preserving structured server error codes.
 */
async function buildHttpError(
	response: Response,
	action: string,
): Promise<UiApiError> {
	try {
		const raw: unknown = await response.json();
		const parsed = ErrorBody.safeParse(raw);
		if (parsed.success) {
			return new UiApiError(
				`Failed to ${action}: ${parsed.data.error.message}`,
				response.status,
				parsed.data.error.code,
				{
					openThreadIds: parsed.data.error.openThreadIds,
					draftCount: parsed.data.error.draftCount,
				},
			);
		}
	} catch {
		// Fall back to HTTP status text when the error body is not JSON.
	}
	return new UiApiError(
		`Failed to ${action}: HTTP ${response.status} ${response.statusText}`.trim(),
		response.status,
		null,
	);
}
