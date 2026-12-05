import type {
	CommentDto,
	CreateThreadRequest,
	DeleteCommentResponse,
	DiffResponse,
	FileContent,
	FileQuery,
	ReviewerStateResponse,
	SubmitResponse,
	ThreadDto,
	ThreadPosition,
} from "../../shared/index.js";
import type { Vcs } from "../io/vcs/index.js";
import {
	type AuthorTodoResult,
	authorTodo,
	DraftDeletionError,
	planDraftDeletion,
	planSubmission,
	type ReviewState,
	type ReviewThread,
	reviewerWaitingCount,
	type SubmissionPlan,
	waitingOn,
} from "../review/index.js";
import type {
	CommentRecord,
	ReviewRecord,
	Store,
	StoreRead,
	StoreTx,
	ThreadRecord,
} from "../storage/index.js";
import { ServiceError } from "./errors.js";
import type { EventBus } from "./event-bus.js";
import { ulid } from "./ulid.js";

/**
 * Dependencies required to construct a `ReviewService` (DESIGN §5.2).
 */
export type ReviewServiceOptions = {
	/** SQLite persistence adapter; every mutation runs in one `store.transaction()`. */
	readonly store: Store;
	/** Read-only VCS adapter for snapshot diffs, Base verification, and blob reads. */
	readonly vcs: Vcs;
	/** In-process EventBus notified only after transactions commit (C7). */
	readonly bus: EventBus;
	/** Clock returning epoch milliseconds; defaults to `Date.now`. */
	readonly now?: () => number;
	/** Internal ULID generator for Reviews, Comments, and Submissions; defaults to `ulid`. */
	readonly newId?: () => string;
};

/**
 * Reviewer-facing operations invoked by cookie-authenticated `ui/*` routes (DESIGN §5.2).
 */
export interface ReviewerService {
	/**
	 * Returns the active Review (or `null`), all its Threads with Comments (including Drafts),
	 * and the count of Open Threads waiting on the Reviewer (U4).
	 */
	getState(): ReviewerStateResponse;

	/**
	 * Captures a fresh snapshot diff against the active Review's pinned Base (or current `HEAD`
	 * when no Review is active) and returns the diff with current Line Thread positions.
	 * Serialized behind an in-process mutex so syncs never overlap.
	 */
	getDiff(): Promise<DiffResponse>;

	/**
	 * Reads a file's content from the requested `snapshot` (`side === "work"`) or the active
	 * Base (`side === "base"`). Never reads from the working tree on disk.
	 *
	 * @param query - Snapshot SHA, workspace-relative path, and side (`"base"` or `"work"`).
	 * @returns `"text"`, `"binary"`, or `"missing"` `FileContent`.
	 */
	readFile(query: FileQuery): Promise<FileContent>;

	/**
	 * Creates a new Line or Workspace Thread with its opening Draft Comment.
	 * When no Review is active, starts a Review pinned to the supplied `base` (or `HEAD` for a
	 * Workspace Thread without `base`) (R2).
	 *
	 * @param input - Thread kind, anchor metadata (for Line Threads), and opening Comment body.
	 * @returns The newly created `ThreadDto`.
	 * @throws {ServiceError} With `"base-missing"` if the supplied `base` does not exist when
	 *   starting a new Review.
	 */
	createThread(input: CreateThreadRequest): Promise<ThreadDto>;

	/**
	 * Appends a new Draft reply Comment to an existing Thread in the active Review.
	 *
	 * @param threadId - Workspace-wide numeric sequence id of the target Thread.
	 * @param body - Markdown body of the Draft Comment.
	 * @returns The created `CommentDto`.
	 * @throws {ServiceError} With `"not-found"` if no active Review or matching Thread exists.
	 */
	addComment(threadId: number, body: string): CommentDto;

	/**
	 * Updates the Markdown body of an existing Draft Comment in the active Review.
	 *
	 * @param commentId - Internal ULID of the Draft Comment.
	 * @param body - Replacement Markdown body.
	 * @returns The updated `CommentDto`.
	 * @throws {ServiceError} With `"not-found"` if missing, or `"invalid-state"` if already
	 *   submitted or in a completed Review.
	 */
	editComment(commentId: string, body: string): CommentDto;

	/**
	 * Deletes a Draft Comment, potentially deleting its never-submitted Thread or discarding
	 * the never-submitted Review (R2).
	 *
	 * @param commentId - Internal ULID of the Draft Comment to delete.
	 * @returns The deletion scope (`"delete-comment"`, `"delete-thread"`, or `"discard-review"`)
	 *   and the owning `threadId`.
	 * @throws {ServiceError} With `"not-found"` if missing, or `"invalid-state"` if submitted
	 *   or in a completed Review.
	 */
	deleteComment(commentId: string): DeleteCommentResponse;

	/**
	 * Atomically Submits all Draft Comments and pending status changes in the active Review
	 * as one Submission batch (S3, ST2–ST4).
	 *
	 * @returns The new `submissionId`, count of submitted Comments, and applied/skipped status counts.
	 * @throws {ServiceError} With `"invalid-state"` if no Review is active or no Drafts exist.
	 */
	submit(): SubmitResponse;
}

/**
 * Author-facing operations invoked by bearer-authenticated `agent/*` routes (DESIGN §5.2).
 */
export interface AuthorService {
	/**
	 * Computes the Author's current to-do list or empty reason for the active Review (P1, P2, R5).
	 */
	pending(): AuthorTodoResult;
}

/**
 * Application service coordinating Review rules, Store transactions, VCS syncs, and EventBus
 * notifications with strict role separation between `reviewer` and `author` (DESIGN §5.2).
 */
export type ReviewService = {
	/** Operations available to the browser UI acting as the Reviewer. */
	readonly reviewer: ReviewerService;
	/** Operations available to coding agents acting as the Author. */
	readonly author: AuthorService;
};

/**
 * Creates a `ReviewService` wired to `store`, `vcs`, and `bus`.
 *
 * Every mutation executes inside a single `store.transaction()` and publishes EventBus
 * invalidations only after that transaction commits (C7). Syncs are serialized behind an
 * in-process mutex so concurrent `getDiff()` calls never clash on the private scratch index.
 *
 * @param options - Store, Vcs, EventBus, and optional clock/id generators.
 * @returns `{ reviewer, author }` service surfaces.
 */
export function createReviewService(
	options: ReviewServiceOptions,
): ReviewService {
	const { store, vcs, bus } = options;
	const now = options.now ?? Date.now;
	const newId = options.newId ?? ulid;
	const runSyncExclusive = createAsyncMutex();

	const reviewer: ReviewerService = {
		getState: () => loadReviewerState(store),
		getDiff: () => runSyncExclusive(() => computeDiff(store, vcs)),
		readFile: (query) => readSnapshotFile(store, vcs, query),
		createThread: (input) =>
			createThreadWithReview(store, vcs, bus, now, newId, input),
		addComment: (threadId, body) =>
			addDraftComment(store, bus, now, newId, threadId, body),
		editComment: (commentId, body) =>
			editDraftComment(store, bus, now, commentId, body),
		deleteComment: (commentId) => deleteDraftComment(store, bus, commentId),
		submit: () => submitActiveReview(store, bus, now, newId),
	};

	const author: AuthorService = {
		pending: () => computeAuthorPending(store),
	};

	return { reviewer, author };
}

/**
 * Loads the active Review, its Threads with Comments, and the Reviewer waiting count.
 */
function loadReviewerState(store: StoreRead): ReviewerStateResponse {
	const review = store.getActiveReview();
	if (review === null) {
		return { review: null, threads: [], waitingOnReviewer: 0 };
	}

	const { threads, commentsByThread, reviewState } = loadReviewBundle(
		store,
		review,
	);
	const threadDtos = threads.map((thread) =>
		toThreadDto(thread, commentsByThread.get(thread.id) ?? []),
	);

	return {
		review,
		threads: threadDtos,
		waitingOnReviewer: reviewerWaitingCount(reviewState),
	};
}

/**
 * Computes a snapshot diff against the active Review's pinned Base (or `HEAD`) and attaches
 * each Line Thread's current position.
 */
async function computeDiff(store: Store, vcs: Vcs): Promise<DiffResponse> {
	const review = store.getActiveReview();
	const base = review !== null ? review.baseSha : await vcs.currentBase();
	const diff = await vcs.sync(base);

	const positions: Record<string, ThreadPosition> = {};
	if (review !== null) {
		for (const thread of store.listThreads(review.id)) {
			if (thread.kind === "line") {
				positions[String(thread.id)] = {
					path: thread.curPath,
					start: thread.curStart,
					end: thread.curEnd,
					outdated: thread.outdated,
				};
			}
		}
	}

	return {
		base: diff.base,
		snapshot: diff.snapshot,
		files: diff.files,
		positions,
	};
}

/**
 * Reads file content from the requested snapshot (`"work"`) or Base (`"base"`).
 */
async function readSnapshotFile(
	store: Store,
	vcs: Vcs,
	query: FileQuery,
): Promise<FileContent> {
	if (query.side === "work") {
		return vcs.readFile(query.snapshot, query.path);
	}
	const review = store.getActiveReview();
	const base = review !== null ? review.baseSha : await vcs.currentBase();
	return vcs.readFile(base, query.path);
}

/**
 * Verifies Base (if starting a Review), creates the Review/Thread/opening Draft in one
 * transaction, and publishes invalidations after commit.
 */
async function createThreadWithReview(
	store: Store,
	vcs: Vcs,
	bus: EventBus,
	now: () => number,
	newId: () => string,
	input: CreateThreadRequest,
): Promise<ThreadDto> {
	const existingReview = store.getActiveReview();
	const baseToPin =
		existingReview === null ? await resolveBaseForNewReview(vcs, input) : null;

	const { thread, reviewStarted } = store.transaction((tx) =>
		insertThreadInTx(tx, now(), newId, input, baseToPin),
	);

	if (reviewStarted) {
		bus.publish({ type: "review-changed" });
	}
	bus.publish({ type: "thread-changed", id: thread.id });
	bus.publish({ type: "drafts-changed" });

	return thread;
}

/**
 * Validates or resolves the Base SHA to pin when the first Thread starts a Review (R2).
 */
async function resolveBaseForNewReview(
	vcs: Vcs,
	input: CreateThreadRequest,
): Promise<string> {
	const requestedBase = input.base;
	if (requestedBase === undefined) {
		return vcs.currentBase();
	}
	const exists = await vcs.baseExists(requestedBase);
	if (!exists) {
		throw new ServiceError(
			"base-missing",
			`Base "${requestedBase}" no longer exists in this repository; reload the diff.`,
		);
	}
	return requestedBase;
}

/**
 * Inserts a new Review (when needed), Thread, and opening Draft Comment inside one transaction.
 */
function insertThreadInTx(
	tx: StoreTx,
	timestamp: number,
	newId: () => string,
	input: CreateThreadRequest,
	baseToPin: string | null,
): { readonly thread: ThreadDto; readonly reviewStarted: boolean } {
	let review = tx.getActiveReview();
	let reviewStarted = false;

	if (review === null) {
		if (baseToPin === null) {
			throw new ServiceError(
				"invalid-state",
				"Cannot start a Review without a resolved Base SHA.",
			);
		}
		review = tx.createReview({
			id: newId(),
			baseSha: baseToPin,
			startedAt: timestamp,
		});
		reviewStarted = true;
	}

	const threadId = tx.nextThreadId();
	const threadRecord =
		input.kind === "workspace"
			? tx.createThread({
					id: threadId,
					reviewId: review.id,
					kind: "workspace",
				})
			: tx.createThread({
					id: threadId,
					reviewId: review.id,
					kind: "line",
					path: input.path,
					basePath: input.basePath ?? null,
					side: input.side,
					start: input.start,
					end: input.end,
					snapshot: input.snapshot,
					contextBefore: input.contextBefore,
					contextAfter: input.contextAfter,
					// Until M10, a new Thread's cur_* copies its original anchor.
					curPath: input.path,
					curStart: input.start,
					curEnd: input.end,
					outdated: false,
				});

	const openingComment = tx.createComment({
		id: newId(),
		threadId,
		role: "reviewer",
		label: null,
		body: input.body,
		state: "draft",
		submissionId: null,
		createdAt: timestamp,
	});

	return {
		thread: toThreadDto(threadRecord, [openingComment]),
		reviewStarted,
	};
}

/**
 * Appends a Reviewer Draft Comment to an active Review's Thread and publishes after commit.
 */
function addDraftComment(
	store: Store,
	bus: EventBus,
	now: () => number,
	newId: () => string,
	threadId: number,
	body: string,
): CommentDto {
	const comment = store.transaction((tx) => {
		const review = tx.getActiveReview();
		const thread = tx.getThread(threadId);
		if (review === null || thread === null || thread.reviewId !== review.id) {
			throw new ServiceError(
				"not-found",
				`Thread #${threadId} was not found in the active Review.`,
			);
		}
		return tx.createComment({
			id: newId(),
			threadId,
			role: "reviewer",
			label: null,
			body,
			state: "draft",
			submissionId: null,
			createdAt: now(),
		});
	});

	bus.publish({ type: "thread-changed", id: threadId });
	bus.publish({ type: "drafts-changed" });
	return comment;
}

/**
 * Edits a Draft Comment body in the active Review and publishes after commit.
 */
function editDraftComment(
	store: Store,
	bus: EventBus,
	now: () => number,
	commentId: string,
	body: string,
): CommentDto {
	const updated = store.transaction((tx) => {
		const comment = tx.getComment(commentId);
		if (comment === null) {
			throw new ServiceError("not-found", `Comment "${commentId}" not found.`);
		}
		if (comment.state !== "draft") {
			throw new ServiceError(
				"invalid-state",
				`Comment "${commentId}" has already been submitted and cannot be edited.`,
			);
		}
		const review = tx.getActiveReview();
		const thread = tx.getThread(comment.threadId);
		if (review === null || thread === null || thread.reviewId !== review.id) {
			throw new ServiceError(
				"invalid-state",
				`Comment "${commentId}" belongs to a completed Review and cannot be edited.`,
			);
		}
		const timestamp = now();
		tx.updateCommentBody(commentId, body, timestamp);
		return { ...comment, body, updatedAt: timestamp };
	});

	bus.publish({ type: "thread-changed", id: updated.threadId });
	bus.publish({ type: "drafts-changed" });
	return updated;
}

/**
 * Deletes a Draft Comment (and possibly its Thread or the never-submitted Review) and publishes
 * invalidations after commit.
 */
function deleteDraftComment(
	store: Store,
	bus: EventBus,
	commentId: string,
): DeleteCommentResponse {
	const result = store.transaction((tx) => {
		const comment = tx.getComment(commentId);
		if (comment === null) {
			throw new ServiceError("not-found", `Comment "${commentId}" not found.`);
		}
		const review = tx.getActiveReview();
		const thread = tx.getThread(comment.threadId);
		if (review === null || thread === null || thread.reviewId !== review.id) {
			throw new ServiceError(
				"invalid-state",
				comment.state === "draft"
					? `Comment "${commentId}" belongs to a completed Review and cannot be deleted.`
					: `Comment "${commentId}" has already been submitted and cannot be deleted.`,
			);
		}

		const { reviewState } = loadReviewBundle(tx, review);
		const action = runDraftDeletionPlan(reviewState, commentId);

		if (action === "delete-comment") {
			tx.deleteComment(commentId);
		} else if (action === "delete-thread") {
			tx.deleteThread(comment.threadId);
		} else {
			tx.deleteReview(review.id);
		}

		return { action, threadId: comment.threadId };
	});

	if (result.action === "discard-review") {
		bus.publish({ type: "review-changed" });
	} else {
		bus.publish({ type: "thread-changed", id: result.threadId });
	}
	bus.publish({ type: "drafts-changed" });
	return result;
}

/**
 * Runs `planDraftDeletion` and maps `DraftDeletionError` into `ServiceError`.
 */
function runDraftDeletionPlan(
	reviewState: ReviewState,
	commentId: string,
): DeleteCommentResponse["action"] {
	try {
		return planDraftDeletion(reviewState, commentId);
	} catch (error) {
		if (error instanceof DraftDeletionError) {
			throw new ServiceError(error.code, error.message, { cause: error });
		}
		throw error;
	}
}

/**
 * Atomically submits all Reviewer Drafts in the active Review and publishes after commit.
 */
function submitActiveReview(
	store: Store,
	bus: EventBus,
	now: () => number,
	newId: () => string,
): SubmitResponse {
	const committed = store.transaction((tx) => {
		const review = tx.getActiveReview();
		if (review === null) {
			throw new ServiceError("invalid-state", "No active Review to submit.");
		}

		const timestamp = now();
		const { commentsByThread, reviewState } = loadReviewBundle(tx, review);
		const plan = planSubmission(reviewState, timestamp);
		if (isEmptySubmissionPlan(plan)) {
			throw new ServiceError(
				"invalid-state",
				"There are no Drafts to submit in the active Review.",
			);
		}

		const submissionId = newId();
		tx.createSubmission({
			id: submissionId,
			reviewId: review.id,
			submittedAt: timestamp,
		});
		tx.submitComments(plan.commentIdsToSubmit, submissionId);
		applySubmissionStatusChanges(tx, plan);

		const affectedThreadIds = collectAffectedThreadIds(plan, commentsByThread);
		return {
			response: {
				submissionId,
				submitted: plan.commentIdsToSubmit.length,
				statusChanges: {
					applied: plan.appliedStatusChanges.length,
					skipped: plan.skippedStatusChanges.length,
				},
			},
			affectedThreadIds,
		};
	});

	for (const threadId of committed.affectedThreadIds) {
		bus.publish({ type: "thread-changed", id: threadId });
	}
	bus.publish({ type: "drafts-changed" });
	return committed.response;
}

/**
 * Applies status updates and clears pending statuses described by `plan` inside a transaction.
 */
function applySubmissionStatusChanges(tx: StoreTx, plan: SubmissionPlan): void {
	for (const change of plan.appliedStatusChanges) {
		if (change.change === "resolve") {
			tx.updateThreadStatus({
				threadId: change.threadId,
				status: "resolved",
				resolvedByRole: change.resolvedByRole,
				resolvedByLabel: null,
				resolvedAt: change.resolvedAt,
			});
		} else {
			tx.updateThreadStatus({
				threadId: change.threadId,
				status: "open",
				reopenedAt: change.reopenedAt,
			});
		}
		tx.setPendingStatus(change.threadId, null);
	}

	for (const skipped of plan.skippedStatusChanges) {
		tx.setPendingStatus(skipped.threadId, null);
	}

	for (const reopened of plan.reopenedByComment) {
		tx.updateThreadStatus({
			threadId: reopened.threadId,
			status: "open",
			reopenedAt: reopened.reopenedAt,
		});
	}
}

/**
 * Reports whether a `SubmissionPlan` contains no Draft Comments and no pending status changes.
 */
function isEmptySubmissionPlan(plan: SubmissionPlan): boolean {
	return (
		plan.commentIdsToSubmit.length === 0 &&
		plan.appliedStatusChanges.length === 0 &&
		plan.skippedStatusChanges.length === 0
	);
}

/**
 * Returns the sorted unique Thread ids touched by a committed `SubmissionPlan`.
 */
function collectAffectedThreadIds(
	plan: SubmissionPlan,
	commentsByThread: ReadonlyMap<number, readonly CommentRecord[]>,
): number[] {
	const commentIdSet = new Set(plan.commentIdsToSubmit);
	const threadIds = new Set<number>();

	for (const [threadId, comments] of commentsByThread) {
		if (comments.some((comment) => commentIdSet.has(comment.id))) {
			threadIds.add(threadId);
		}
	}
	for (const change of plan.appliedStatusChanges) {
		threadIds.add(change.threadId);
	}
	for (const skipped of plan.skippedStatusChanges) {
		threadIds.add(skipped.threadId);
	}
	for (const reopened of plan.reopenedByComment) {
		threadIds.add(reopened.threadId);
	}

	return [...threadIds].sort((a, b) => a - b);
}

/**
 * Computes the Author's to-do result for the active Review (or `"no-active-review"`).
 */
function computeAuthorPending(store: StoreRead): AuthorTodoResult {
	const review = store.getActiveReview();
	if (review === null) {
		return authorTodo(null);
	}
	const { reviewState } = loadReviewBundle(store, review);
	return authorTodo(reviewState);
}

/**
 * Loads all Threads and Comments for `review` and builds the pure `ReviewState` projection.
 */
function loadReviewBundle(
	store: StoreRead,
	review: ReviewRecord,
): {
	readonly threads: readonly ThreadRecord[];
	readonly commentsByThread: ReadonlyMap<number, readonly CommentRecord[]>;
	readonly reviewState: ReviewState;
} {
	const threads = store.listThreads(review.id);
	const comments = store.listCommentsByReview(review.id);
	const commentsByThread = new Map<number, CommentRecord[]>();

	for (const comment of comments) {
		const bucket = commentsByThread.get(comment.threadId);
		if (bucket === undefined) {
			commentsByThread.set(comment.threadId, [comment]);
		} else {
			bucket.push(comment);
		}
	}

	const reviewThreads: ReviewThread[] = threads.map((thread) => ({
		id: thread.id,
		status: thread.status,
		pendingStatus: thread.pendingStatus,
		comments: commentsByThread.get(thread.id) ?? [],
	}));

	return {
		threads,
		commentsByThread,
		reviewState: {
			completedAt: review.completedAt,
			threads: reviewThreads,
		},
	};
}

/**
 * Converts a stored `ThreadRecord` and its Comments into the API `ThreadDto` with computed `waitingOn`.
 */
function toThreadDto(
	thread: ThreadRecord,
	comments: readonly CommentRecord[],
): ThreadDto {
	const waiting = waitingOn({ status: thread.status, comments });
	const common = {
		id: thread.id,
		reviewId: thread.reviewId,
		status: thread.status,
		waitingOn: waiting,
		resolvedByRole: thread.resolvedByRole,
		resolvedByLabel: thread.resolvedByLabel,
		resolvedAt: thread.resolvedAt,
		reopenedAt: thread.reopenedAt,
		pendingStatus: thread.pendingStatus,
		comments: [...comments],
	};

	if (thread.kind === "workspace") {
		return { ...common, kind: "workspace" };
	}

	return {
		...common,
		kind: "line",
		path: thread.path,
		basePath: thread.basePath,
		side: thread.side,
		start: thread.start,
		end: thread.end,
		snapshot: [...thread.snapshot],
		contextBefore: [...thread.contextBefore],
		contextAfter: [...thread.contextAfter],
		curPath: thread.curPath,
		curStart: thread.curStart,
		curEnd: thread.curEnd,
		outdated: thread.outdated,
	};
}

/**
 * Returns an in-process async mutex ensuring only one sync executes at a time.
 */
function createAsyncMutex(): <T>(fn: () => Promise<T>) => Promise<T> {
	let tail: Promise<void> = Promise.resolve();

	return async <T>(fn: () => Promise<T>): Promise<T> => {
		const previous = tail;
		let release: () => void = () => undefined;
		tail = new Promise<void>((resolve) => {
			release = resolve;
		});

		await previous;
		try {
			return await fn();
		} finally {
			release();
		}
	};
}
