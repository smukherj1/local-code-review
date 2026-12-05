/**
 * Machine-readable failure codes reported by `ReviewService`.
 * - `"not-found"`: Target Thread or Comment does not exist in the active Review.
 * - `"invalid-state"`: Operation is disallowed in the resource's current state (e.g. editing a submitted Comment).
 * - `"base-missing"`: Supplied Base SHA no longer exists in the repository when starting a Review.
 * - `"open-threads"`: Completing a Review with Open Threads without confirmation (409).
 * - `"thread-in-completed-review"`: Target Thread belongs to a Completed Review (410).
 */
export type ServiceErrorCode =
	| "not-found"
	| "invalid-state"
	| "base-missing"
	| "open-threads"
	| "thread-in-completed-review";

/** Optional structured fields attached to a `ServiceError`. */
export type ServiceErrorOptions = ErrorOptions & {
	/** Open Thread ids included with `"open-threads"` errors (R3). */
	readonly openThreadIds?: readonly number[];
	/** Unsubmitted Draft count included with `"open-threads"` errors (R3). */
	readonly draftCount?: number;
};

/**
 * Structured domain error thrown by `ReviewService` and mapped by `http` to 404/409/410 responses.
 */
export class ServiceError extends Error {
	/** Machine-readable classification of the failure. */
	readonly code: ServiceErrorCode;
	/** Open Thread ids attached when `code === "open-threads"`. */
	readonly openThreadIds?: readonly number[];
	/** Unsubmitted Draft count attached when `code === "open-threads"`. */
	readonly draftCount?: number;

	/**
	 * Constructs a `ServiceError` with a closed error code, context message, and optional details.
	 *
	 * @param code - Closed service error code.
	 * @param message - Human-readable explanation of what failed.
	 * @param options - Optional cause and structured error details (e.g. `openThreadIds`, `draftCount`).
	 */
	constructor(
		code: ServiceErrorCode,
		message: string,
		options?: ServiceErrorOptions,
	) {
		super(message, options);
		this.name = "ServiceError";
		this.code = code;
		this.openThreadIds = options?.openThreadIds;
		this.draftCount = options?.draftCount;
	}
}
