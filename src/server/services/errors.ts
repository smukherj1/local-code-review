/**
 * Machine-readable failure codes reported by `ReviewService`.
 * - `"not-found"`: Target Thread or Comment does not exist in the active Review.
 * - `"invalid-state"`: Operation is disallowed in the resource's current state (e.g. editing a submitted Comment).
 * - `"base-missing"`: Supplied Base SHA no longer exists in the repository when starting a Review.
 * - `"thread-in-completed-review"`: Target Thread belongs to a Completed Review (410).
 */
export type ServiceErrorCode =
	| "not-found"
	| "invalid-state"
	| "base-missing"
	| "thread-in-completed-review";

/**
 * Structured domain error thrown by `ReviewService` and mapped by `http` to 404/409 responses.
 */
export class ServiceError extends Error {
	/** Machine-readable classification of the failure. */
	readonly code: ServiceErrorCode;

	/**
	 * Constructs a `ServiceError` with a closed error code, context message, and optional cause.
	 *
	 * @param code - Closed service error code.
	 * @param message - Human-readable explanation of what failed.
	 * @param options - Optional standard error options (such as `{ cause }`).
	 */
	constructor(code: ServiceErrorCode, message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "ServiceError";
		this.code = code;
	}
}
