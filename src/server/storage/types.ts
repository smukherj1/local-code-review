import type {
	CommentState,
	PendingStatusChange,
	Relocation,
	Role,
	Side,
	ThreadStatus,
} from "../../shared/index.js";

/**
 * Machine-readable failure codes reported by the SQLite storage adapter.
 * - `"db-too-new"`: Database `PRAGMA user_version` is newer than this version of lcr supports.
 * - `"migration-failed"`: Schema inspection or migration execution failed.
 * - `"open-failed"`: Creating the data directory or opening `lcr.db` failed.
 * - `"transaction-failed"`: Beginning, committing, rolling back, or validating a transaction failed.
 * - `"query-failed"`: Executing a SQL read or write statement failed.
 * - `"corrupt-data"`: Persisted database rows violate expected storage invariants or JSON encoding.
 */
export type StoreErrorCode =
	| "db-too-new"
	| "migration-failed"
	| "open-failed"
	| "transaction-failed"
	| "query-failed"
	| "corrupt-data";

/**
 * Structured error thrown by Store operations with a closed `StoreErrorCode`.
 */
export class StoreError extends Error {
	/** Machine-readable classification of the storage failure. */
	readonly code: StoreErrorCode;

	/**
	 * Constructs a `StoreError` with a code, context message, and optional underlying cause.
	 *
	 * @param code - Structured error code classifying the failure.
	 * @param message - Human-readable description of what was attempted and why it failed.
	 * @param options - Optional standard error options (such as `{ cause }`).
	 */
	constructor(code: StoreErrorCode, message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "StoreError";
		this.code = code;
	}
}

/**
 * Persisted Review record stored in the `reviews` table (R1–R4).
 */
export type ReviewRecord = {
	/** Internal ULID identifier of the Review. */
	readonly id: string;
	/** Pinned Base tree/commit SHA (or empty tree SHA in a repo with no commits). */
	readonly baseSha: string;
	/** Epoch millisecond timestamp when the Review started. */
	readonly startedAt: number;
	/** Epoch millisecond timestamp when the Review was completed, or `null` while active. */
	readonly completedAt: number | null;
};

/**
 * Persisted Line Thread record anchored to a file and line range (T1–T5).
 */
export type LineThreadRecord = ThreadCommonFields & {
	/** Discriminator identifying this record as a Line Thread. */
	readonly kind: "line";
	/** Original workspace-relative file path captured when the Thread was created. */
	readonly path: string;
	/** File path in the pinned Base at creation, or `null` for brand-new untracked files. */
	readonly basePath: string | null;
	/** Diff side (`"base"` or `"work"`) where the anchor was created. */
	readonly side: Side;
	/** Original 1-based inclusive start line number at creation. */
	readonly start: number;
	/** Original 1-based inclusive end line number at creation. */
	readonly end: number;
	/** Exact anchored lines captured at creation without line terminators. */
	readonly snapshot: readonly string[];
	/** Up to `ANCHOR_CONTEXT_LINES` lines immediately preceding the anchored range. */
	readonly contextBefore: readonly string[];
	/** Up to `ANCHOR_CONTEXT_LINES` lines immediately following the anchored range. */
	readonly contextAfter: readonly string[];
	/** Latest relocated workspace-relative file path. */
	readonly curPath: string;
	/** Latest relocated 1-based inclusive start line number. */
	readonly curStart: number;
	/** Latest relocated 1-based inclusive end line number. */
	readonly curEnd: number;
	/** Whether the anchor could not be located on the latest sync (T5). */
	readonly outdated: boolean;
};

/**
 * Persisted Workspace Thread record attached to the Workspace change as a whole (T1).
 */
export type WorkspaceThreadRecord = ThreadCommonFields & {
	/** Discriminator identifying this record as a Workspace Thread. */
	readonly kind: "workspace";
};

/**
 * Union of all persisted Thread record variants.
 */
export type ThreadRecord = LineThreadRecord | WorkspaceThreadRecord;

/**
 * Persisted Comment record stored in the `comments` table (S1–S4).
 */
export type CommentRecord = {
	/** Internal ULID identifier of the Comment. */
	readonly id: string;
	/** Workspace-wide numeric sequence identifier of the parent Thread. */
	readonly threadId: number;
	/** Participant role (`"reviewer"` or `"author"`) that authored the Comment. */
	readonly role: Role;
	/** Self-reported participant label (for example `"claude-code"`), or `null` if omitted. */
	readonly label: string | null;
	/** Markdown body of the Comment. */
	readonly body: string;
	/** Visibility state (`"draft"` or `"submitted"`). */
	readonly state: CommentState;
	/** Submission ULID for submitted Reviewer Comments, or `null` for Drafts and Author Comments. */
	readonly submissionId: string | null;
	/** Epoch millisecond timestamp when the Comment was created. */
	readonly createdAt: number;
	/** Epoch millisecond timestamp when the Comment was last updated. */
	readonly updatedAt: number;
};

/**
 * Persisted Submission batch record stored in the `submissions` table (S3).
 */
export type SubmissionRecord = {
	/** Internal ULID identifier of the Submission. */
	readonly id: string;
	/** Identifier of the parent Review. */
	readonly reviewId: string;
	/** Epoch millisecond timestamp when the Submission was committed. */
	readonly submittedAt: number;
};

/**
 * Parameters required to insert a new active Review row.
 */
export type CreateReviewInput = {
	/** Internal ULID identifier for the new Review. */
	readonly id: string;
	/** Pinned Base SHA recorded when the first Thread starts the Review. */
	readonly baseSha: string;
	/** Epoch millisecond timestamp when the Review started. */
	readonly startedAt: number;
};

/**
 * Parameters required to insert a new Line or Workspace Thread row.
 */
export type CreateThreadInput =
	| {
			/** Pre-allocated workspace-wide numeric Thread id from `nextThreadId()`. */
			readonly id: number;
			/** Identifier of the owning Review. */
			readonly reviewId: string;
			/** Workspace Thread variant discriminator. */
			readonly kind: "workspace";
	  }
	| {
			/** Pre-allocated workspace-wide numeric Thread id from `nextThreadId()`. */
			readonly id: number;
			/** Identifier of the owning Review. */
			readonly reviewId: string;
			/** Line Thread variant discriminator. */
			readonly kind: "line";
			/** Original workspace-relative file path at Thread creation. */
			readonly path: string;
			/** File path in the pinned Base, or `null` if absent from Base. */
			readonly basePath: string | null;
			/** Diff side (`"base"` or `"work"`) where the Thread is anchored. */
			readonly side: Side;
			/** Original 1-based inclusive start line number. */
			readonly start: number;
			/** Original 1-based inclusive end line number. */
			readonly end: number;
			/** Exact anchored lines captured without line terminators. */
			readonly snapshot: readonly string[];
			/** Up to `ANCHOR_CONTEXT_LINES` context lines preceding the anchor. */
			readonly contextBefore: readonly string[];
			/** Up to `ANCHOR_CONTEXT_LINES` context lines following the anchor. */
			readonly contextAfter: readonly string[];
			/** Initial relocated path; defaults to `path` when omitted. */
			readonly curPath?: string;
			/** Initial relocated start line; defaults to `start` when omitted. */
			readonly curStart?: number;
			/** Initial relocated end line; defaults to `end` when omitted. */
			readonly curEnd?: number;
			/** Initial Outdated flag; defaults to `false` when omitted. */
			readonly outdated?: boolean;
	  };

/**
 * Parameters to transition a Thread between `"open"` and `"resolved"`.
 */
export type UpdateThreadStatusInput =
	| {
			/** Numeric identifier of the Thread to mark `"resolved"`. */
			readonly threadId: number;
			/** Target status `"resolved"`. */
			readonly status: "resolved";
			/** Participant role recorded as the resolver. */
			readonly resolvedByRole: Role;
			/** Optional label recorded for the resolver (for example the agent label). */
			readonly resolvedByLabel: string | null;
			/** Epoch millisecond timestamp when the Thread was resolved. */
			readonly resolvedAt: number;
	  }
	| {
			/** Numeric identifier of the Thread to reopen to `"open"`. */
			readonly threadId: number;
			/** Target status `"open"`. */
			readonly status: "open";
			/** Epoch millisecond timestamp when the Thread was reopened. */
			readonly reopenedAt: number;
	  };

/**
 * Parameters required to insert a new Comment row.
 */
export type CreateCommentInput = {
	/** Internal ULID identifier for the new Comment. */
	readonly id: string;
	/** Numeric identifier of the parent Thread. */
	readonly threadId: number;
	/** Participant role (`"reviewer"` or `"author"`). */
	readonly role: Role;
	/** Participant label (for example from `X-Lcr-Agent`), or `null` if none. */
	readonly label: string | null;
	/** Markdown body of the Comment. */
	readonly body: string;
	/** Initial visibility state (`"draft"` or `"submitted"`). */
	readonly state: CommentState;
	/** Submission ULID when already submitted by a Reviewer, or `null`. */
	readonly submissionId: string | null;
	/** Epoch millisecond creation timestamp. */
	readonly createdAt: number;
	/** Epoch millisecond update timestamp; defaults to `createdAt` when omitted. */
	readonly updatedAt?: number;
};

/**
 * Parameters required to insert a new Submission batch row.
 */
export type CreateSubmissionInput = {
	/** Internal ULID identifier for the new Submission. */
	readonly id: string;
	/** Identifier of the parent Review. */
	readonly reviewId: string;
	/** Epoch millisecond timestamp when the Submission occurred. */
	readonly submittedAt: number;
};

/**
 * Read-only query surface exposed on both `Store` and `StoreTx`.
 */
export interface StoreRead {
	/**
	 * Returns the single active Review (`completedAt === null`), or `null` if none is active.
	 *
	 * @throws {StoreError} If reading or decoding the Review row fails.
	 */
	getActiveReview(): ReviewRecord | null;

	/**
	 * Returns the Review with `reviewId`, or `null` if no such Review exists.
	 *
	 * @param reviewId - Internal ULID of the Review to look up.
	 * @throws {StoreError} If reading or decoding the Review row fails.
	 */
	getReview(reviewId: string): ReviewRecord | null;

	/**
	 * Lists all Reviews in this Workspace ordered chronologically by `startedAt` ascending.
	 *
	 * @throws {StoreError} If reading or decoding Review rows fails.
	 */
	listReviews(): ReviewRecord[];

	/**
	 * Returns the Thread with numeric `threadId`, or `null` if it does not exist.
	 *
	 * @param threadId - Workspace-wide numeric sequence identifier of the Thread.
	 * @throws {StoreError} If reading or decoding the Thread row fails.
	 */
	getThread(threadId: number): ThreadRecord | null;

	/**
	 * Lists all Threads belonging to `reviewId` ordered by numeric `id` ascending.
	 *
	 * @param reviewId - Internal ULID of the owning Review.
	 * @throws {StoreError} If reading or decoding Thread rows fails.
	 */
	listThreads(reviewId: string): ThreadRecord[];

	/**
	 * Returns the Comment with `commentId`, or `null` if it does not exist.
	 *
	 * @param commentId - Internal ULID of the Comment to look up.
	 * @throws {StoreError} If reading or decoding the Comment row fails.
	 */
	getComment(commentId: string): CommentRecord | null;

	/**
	 * Lists all Comments on `threadId` ordered chronologically for review rules:
	 * submitted Comments ordered by effective submission timestamp (`COALESCE(submitted_at, created_at)`),
	 * followed by Draft Comments ordered by `createdAt`.
	 *
	 * @param threadId - Numeric identifier of the parent Thread.
	 * @throws {StoreError} If reading or decoding Comment rows fails.
	 */
	listCommentsByThread(threadId: number): CommentRecord[];

	/**
	 * Lists all Comments across `reviewId` ordered by `threadId` ascending and then
	 * the same effective chronological order as `listCommentsByThread`.
	 *
	 * @param reviewId - Internal ULID of the parent Review.
	 * @throws {StoreError} If reading or decoding Comment rows fails.
	 */
	listCommentsByReview(reviewId: string): CommentRecord[];

	/**
	 * Returns the Submission with `submissionId`, or `null` if it does not exist.
	 *
	 * @param submissionId - Internal ULID of the Submission to look up.
	 * @throws {StoreError} If reading or decoding the Submission row fails.
	 */
	getSubmission(submissionId: string): SubmissionRecord | null;

	/**
	 * Lists all Submissions for `reviewId` ordered chronologically by `submittedAt` ascending.
	 *
	 * @param reviewId - Internal ULID of the owning Review.
	 * @throws {StoreError} If reading or decoding Submission rows fails.
	 */
	listSubmissions(reviewId: string): SubmissionRecord[];
}

/**
 * Transactional read/write handle passed to callbacks inside `Store.transaction`.
 */
export interface StoreTx extends StoreRead {
	/**
	 * Allocates and returns the next Workspace-wide monotonic Thread id (`>= 1`).
	 * Ids are never reused even if a Thread is deleted or its Review is completed.
	 *
	 * @throws {StoreError} If advancing the sequence fails or the sequence row is missing.
	 */
	nextThreadId(): number;

	/**
	 * Creates a new active Review row.
	 *
	 * @param input - Initial Review fields (`id`, `baseSha`, `startedAt`).
	 * @returns The persisted `ReviewRecord` with `completedAt: null`.
	 * @throws {StoreError} If inserting fails (including when another active Review already exists).
	 */
	createReview(input: CreateReviewInput): ReviewRecord;

	/**
	 * Marks an active Review as completed at `completedAt`.
	 *
	 * @param reviewId - Identifier of the active Review to complete.
	 * @param completedAt - Epoch millisecond completion timestamp.
	 * @returns `true` if an active Review row was updated, or `false` if none matched.
	 * @throws {StoreError} If the update statement fails.
	 */
	completeReview(reviewId: string, completedAt: number): boolean;

	/**
	 * Deletes a Review and cascades deletion to its Threads, Comments, and Submissions (R2).
	 *
	 * @param reviewId - Identifier of the Review to delete.
	 * @returns `true` if a Review row was deleted, or `false` if none matched.
	 * @throws {StoreError} If the delete statement fails.
	 */
	deleteReview(reviewId: string): boolean;

	/**
	 * Inserts a new Line or Workspace Thread row.
	 *
	 * @param input - Thread creation fields including pre-allocated `id`.
	 * @returns The persisted `ThreadRecord`.
	 * @throws {StoreError} If inserting fails or violates table constraints.
	 */
	createThread(input: CreateThreadInput): ThreadRecord;

	/**
	 * Deletes a Thread and cascades deletion to its Comments.
	 *
	 * @param threadId - Numeric identifier of the Thread to delete.
	 * @returns `true` if a Thread row was deleted, or `false` if none matched.
	 * @throws {StoreError} If the delete statement fails.
	 */
	deleteThread(threadId: number): boolean;

	/**
	 * Applies an immediate or Submitted status transition on a Thread.
	 * Resolving records resolver metadata; reopening clears resolver metadata and sets `reopenedAt`.
	 *
	 * @param input - Target Thread id, new status, and corresponding transition metadata.
	 * @returns `true` if the Thread existed and was updated, or `false` if not found.
	 * @throws {StoreError} If the update statement fails.
	 */
	updateThreadStatus(input: UpdateThreadStatusInput): boolean;

	/**
	 * Sets or clears the Reviewer's drafted `pendingStatus` change on a Thread (ST2).
	 *
	 * @param threadId - Numeric identifier of the target Thread.
	 * @param pendingStatus - `"resolve"`, `"reopen"`, or `null` to clear.
	 * @returns `true` if the Thread existed and was updated, or `false` if not found.
	 * @throws {StoreError} If the update statement fails.
	 */
	setPendingStatus(
		threadId: number,
		pendingStatus: PendingStatusChange | null,
	): boolean;

	/**
	 * Persists relocated positions and `outdated` flags for Line Threads (T4, T5).
	 * Workspace Threads matching any id are ignored.
	 *
	 * @param relocations - Computed anchor relocations for Line Threads.
	 * @throws {StoreError} If updating any Thread position fails.
	 */
	setPositions(relocations: readonly Relocation[]): void;

	/**
	 * Inserts a new Draft or submitted Comment row.
	 *
	 * @param input - Comment fields.
	 * @returns The persisted `CommentRecord`.
	 * @throws {StoreError} If inserting fails or violates Comment state constraints.
	 */
	createComment(input: CreateCommentInput): CommentRecord;

	/**
	 * Updates the Markdown body and `updatedAt` timestamp of an existing Draft Comment.
	 *
	 * @param commentId - Internal ULID of the Comment to update.
	 * @param body - Replacement Markdown content.
	 * @param updatedAt - Epoch millisecond timestamp of the edit.
	 * @returns `true` if a matching row was updated, or `false` if not found.
	 * @throws {StoreError} If the update statement fails.
	 */
	updateCommentBody(
		commentId: string,
		body: string,
		updatedAt: number,
	): boolean;

	/**
	 * Deletes a Comment row by id.
	 *
	 * @param commentId - Internal ULID of the Comment to delete.
	 * @returns `true` if a row was deleted, or `false` if not found.
	 * @throws {StoreError} If the delete statement fails.
	 */
	deleteComment(commentId: string): boolean;

	/**
	 * Marks Reviewer Draft Comments as `"submitted"` and links them to `submissionId`.
	 *
	 * @param commentIds - Ids of Draft Reviewer Comments to mark submitted.
	 * @param submissionId - ULID of the owning Submission row.
	 * @returns Number of Comment rows transitioned from `"draft"` to `"submitted"`.
	 * @throws {StoreError} If updating any Comment fails.
	 */
	submitComments(commentIds: readonly string[], submissionId: string): number;

	/**
	 * Inserts a new Submission batch record.
	 *
	 * @param input - Submission `id`, `reviewId`, and `submittedAt`.
	 * @returns The persisted `SubmissionRecord`.
	 * @throws {StoreError} If inserting fails.
	 */
	createSubmission(input: CreateSubmissionInput): SubmissionRecord;
}

/**
 * SQLite persistence handle for a single Workspace (`<dataDir>/lcr.db`).
 * All writes must run synchronously inside `transaction()`.
 */
export interface Store extends StoreRead {
	/**
	 * Runs `fn` inside an atomic SQLite transaction (`BEGIN IMMEDIATE` at top level,
	 * `SAVEPOINT` when nested). Rolls back on any thrown error or async return value.
	 *
	 * @param fn - Synchronous callback receiving a read/write `StoreTx`.
	 * @returns Whatever `fn` returns once committed.
	 * @throws {StoreError} With `"transaction-failed"` if SQLite transaction control fails
	 *   or if `fn` returns a Promise/thenable; otherwise re-throws the error thrown by `fn`.
	 */
	transaction<T>(fn: (tx: StoreTx) => T): T;

	/**
	 * Closes the underlying SQLite connection. Calling `close()` more than once is a no-op.
	 */
	close(): void;
}

/**
 * Common metadata shared by Line and Workspace Thread records.
 */
type ThreadCommonFields = {
	/** Workspace-wide numeric sequence identifier of the Thread (shown as `#12`). */
	readonly id: number;
	/** Internal ULID of the Review this Thread belongs to. */
	readonly reviewId: string;
	/** Current persisted status (`"open"` or `"resolved"`). */
	readonly status: ThreadStatus;
	/** Role of the participant who resolved this Thread, or `null` when Open. */
	readonly resolvedByRole: Role | null;
	/** Label of the participant who resolved this Thread, or `null`. */
	readonly resolvedByLabel: string | null;
	/** Epoch millisecond timestamp when resolved, or `null` when Open. */
	readonly resolvedAt: number | null;
	/** Epoch millisecond timestamp when last reopened, or `null` if never reopened. */
	readonly reopenedAt: number | null;
	/** Reviewer's drafted status transition (`"resolve"` or `"reopen"`), or `null`. */
	readonly pendingStatus: PendingStatusChange | null;
};
