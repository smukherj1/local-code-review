import {
	API_PREFIX,
	type DiffResponse,
	ErrorBody,
	type ErrorCode,
	type FileContentResponse,
	type ReviewerStateResponse,
	type Side,
} from "../../shared/index.js";

/** Base path for all cookie-authenticated Reviewer HTTP routes. */
const UI_API_PREFIX = `${API_PREFIX}/ui`;

/**
 * Structured error thrown when a UI API request fails or returns a non-2xx status.
 */
export class UiApiError extends Error {
	/** HTTP status code returned by the server, or `0` for network/transport failures. */
	readonly status: number;
	/** Closed server error code when the response carried a structured error body, or `null`. */
	readonly code: ErrorCode | null;

	/**
	 * Creates a `UiApiError` with HTTP status and optional server `ErrorCode`.
	 *
	 * @param message - Human-readable description including what operation was attempted.
	 * @param status - HTTP status code, or `0` on transport failure.
	 * @param code - Parsed server `ErrorCode`, or `null` if unavailable.
	 * @param options - Optional standard `ErrorOptions` (e.g. `cause`).
	 */
	constructor(
		message: string,
		status: number,
		code: ErrorCode | null,
		options?: ErrorOptions,
	) {
		super(message, options);
		this.name = "UiApiError";
		this.status = status;
		this.code = code;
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
	return fetchUiJson<ReviewerStateResponse>(
		`${UI_API_PREFIX}/state`,
		"load review state",
		signal,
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
	return fetchUiJson<DiffResponse>(
		`${UI_API_PREFIX}/diff`,
		"load diff",
		signal,
	);
}

/**
 * Fetches full file content for one path from a specific Base or snapshot tree (`GET ui/file`).
 *
 * @param snapshot - Snapshot tree SHA from the loaded diff.
 * @param path - Workspace-relative file path to read.
 * @param side - Diff side (`"base"` or `"work"`) to read from.
 * @param signal - Optional abort signal passed through to `fetch`.
 * @returns Parsed `FileContentResponse` (`text`, `binary`, or `missing`).
 * @throws {UiApiError} When the network request fails or the server returns a non-2xx status.
 */
export function fetchFile(
	snapshot: string,
	path: string,
	side: Side,
	signal?: AbortSignal,
): Promise<FileContentResponse> {
	const params = new URLSearchParams({ snapshot, path, side });
	return fetchUiJson<FileContentResponse>(
		`${UI_API_PREFIX}/file?${params.toString()}`,
		`load file "${path}" (${side})`,
		signal,
	);
}

/**
 * Executes a same-origin JSON `GET` request against a `ui/*` endpoint and decodes errors.
 */
async function fetchUiJson<T>(
	url: string,
	action: string,
	signal?: AbortSignal,
): Promise<T> {
	let response: Response;
	try {
		response = await fetch(url, {
			method: "GET",
			credentials: "same-origin",
			headers: { Accept: "application/json" },
			signal,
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
