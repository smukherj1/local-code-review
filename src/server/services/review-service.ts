import {
	ANCHOR_CONTEXT_LINES,
	type Anchor,
	type AuthorPendingResponse,
	type AuthorStatusResponse,
	type AuthorThread,
	type AuthorThreadCode,
	type CommentDto,
	type CompleteReviewResponse,
	type CreateThreadRequest,
	type DeleteCommentResponse,
	type DiffFileQuery,
	type DiffFileResponse,
	type DiffResponse,
	type FileContent,
	type FileQuery,
	type PendingStatusChange,
	type ReviewerStateResponse,
	type SubmitResponse,
	type ThreadDto,
	type ThreadPosition,
	type TreeQuery,
	type TreeResponse,
} from "../../shared/index.js";
import type { DiffSnapshot, Vcs } from "../io/vcs/index.js";
import {
	authorTodo,
	checkPendingStatus,
	DraftDeletionError,
	planAuthorStatus,
	planCompletion,
	planDraftDeletion,
	planSubmission,
	type ReviewState,
	type ReviewThread,
	relocateAnchors,
	reviewerWaitingCount,
	type SubmissionPlan,
	waitingOn,
} from "../review/index.js";
import type {
	CommentRecord,
	LineThreadRecord,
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
	 * Loads the full unified diff hunks for a single collapsed file from a frozen snapshot
	 * ("Load anyway", D4, D6).
	 *
	 * @param query - Snapshot tree SHA and workspace-relative file path.
	 * @returns The file's resolved reviewability and hunks.
	 * @throws {ServiceError} `"base-missing"` if Base was pruned, or `"not-found"` if the path is not in the diff.
	 */
	getDiffFile(query: DiffFileQuery): Promise<DiffFileResponse>;

	/**
	 * Reads a file's content from the requested `snapshot` (`side === "work"`) or the active
	 * Base (`side === "base"`). Never reads from the working tree on disk.
	 *
	 * @param query - Snapshot SHA, workspace-relative path, and side (`"base"` or `"work"`).
	 * @returns `"text"`, `"binary"`, or `"missing"` `FileContent`.
	 */
	readFile(query: FileQuery): Promise<FileContent>;

	/**
	 * Lists every workspace-relative file path present in the frozen `snapshot` tree (tracked
	 * plus untracked non-ignored files) for the full-tree sidebar and fuzzy finder (U1, U2).
	 *
	 * @param query - Snapshot tree SHA returned by `GET ui/diff`.
	 * @returns Snapshot SHA and sorted workspace-relative file paths.
	 * @throws {ServiceError} With `"not-found"` if the snapshot tree does not exist.
	 */
	getTree(query: TreeQuery): Promise<TreeResponse>;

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
	 * Drafts a pending `"resolve"` or `"reopen"` status change on a submitted Thread (ST2).
	 * Takes effect on the next Submit.
	 *
	 * @param threadId - Numeric sequence identifier of the target Thread.
	 * @param change - Requested status transition (`"resolve"` or `"reopen"`).
	 * @returns The updated `ThreadDto` with `pendingStatus` set.
	 * @throws {ServiceError} `"not-found"` if missing from the active Review, or `"invalid-state"`
	 *   if the Thread has never been submitted or is already in the target status.
	 */
	setPendingStatus(threadId: number, change: PendingStatusChange): ThreadDto;

	/**
	 * Clears any drafted pending status change on a Thread in the active Review (ST2).
	 *
	 * @param threadId - Numeric sequence identifier of the target Thread.
	 * @returns The updated `ThreadDto` with `pendingStatus: null`.
	 * @throws {ServiceError} `"not-found"` if missing from the active Review.
	 */
	clearPendingStatus(threadId: number): ThreadDto;

	/**
	 * Atomically Submits all Draft Comments and pending status changes in the active Review
	 * as one Submission batch (S3, ST2–ST4).
	 *
	 * @returns The new `submissionId`, count of submitted Comments, and applied/skipped status counts.
	 * @throws {ServiceError} With `"invalid-state"` if no Review is active or no Drafts exist.
	 */
	submit(): SubmitResponse;

	/**
	 * Marks the active Review as completed (R3–R5).
	 *
	 * When Open Threads remain and `confirm` is `false`, rejects with `"open-threads"` carrying
	 * `{ openThreadIds, draftCount }`. Unsubmitted Drafts stay in the Completed Review as Drafts.
	 *
	 * @param confirm - Whether the Reviewer confirmed completing with Open Threads.
	 * @returns `{ reviewId, completedAt }` of the newly Completed Review.
	 * @throws {ServiceError} `"invalid-state"` if no Review is active, or `"open-threads"` if
	 *   Open Threads remain and `confirm` is `false`.
	 */
	completeReview(confirm: boolean): CompleteReviewResponse;
}

/**
 * Author-facing operations invoked by bearer-authenticated `agent/*` routes (DESIGN §5.2).
 */
export interface AuthorService {
	/**
	 * Syncs against the active Review's Base and returns the Author's to-do Threads with
	 * current code excerpts and submitted Comments, or the reason the list is empty (P1, P2, R5).
	 */
	pending(): Promise<AuthorPendingResponse>;

	/**
	 * Syncs against the active Review's Base and returns one submitted Thread with its code
	 * excerpt and submitted Comments (P2).
	 *
	 * @param threadId - Workspace-wide numeric sequence identifier of the Thread.
	 * @returns The `AuthorThread` payload.
	 * @throws {ServiceError} `"not-found"` if missing or never submitted; `"thread-in-completed-review"`
	 *   if the Thread belongs to a Completed Review.
	 */
	getThread(threadId: number): Promise<AuthorThread>;

	/**
	 * Immediately posts a submitted Author Comment on a Thread and publishes `thread-changed` (S4, ST3).
	 * Posting on a Resolved Thread leaves it Resolved.
	 *
	 * @param threadId - Numeric sequence identifier of the target Thread.
	 * @param body - Markdown body of the Author Comment.
	 * @param label - Self-reported Author label (e.g. from `X-Lcr-Agent`).
	 * @returns The created submitted `CommentDto`.
	 * @throws {ServiceError} `"not-found"` if missing or never submitted; `"thread-in-completed-review"`
	 *   if the Thread belongs to a Completed Review.
	 */
	addComment(threadId: number, body: string, label: string): CommentDto;

	/**
	 * Immediately resolves a Thread (idempotently) and optionally posts a closing Comment (ST2).
	 *
	 * @param threadId - Numeric sequence identifier of the target Thread.
	 * @param label - Self-reported Author label recorded as resolver and Comment author.
	 * @param body - Optional Markdown closing Comment.
	 * @returns `{ thread, changed }` where `changed` is `false` if already Resolved.
	 * @throws {ServiceError} `"not-found"` if missing or never submitted; `"thread-in-completed-review"`
	 *   if the Thread belongs to a Completed Review.
	 */
	resolve(
		threadId: number,
		label: string,
		body?: string,
	): Promise<AuthorStatusResponse>;

	/**
	 * Immediately reopens a Resolved Thread (idempotently) and optionally posts a Comment (ST2).
	 *
	 * @param threadId - Numeric sequence identifier of the target Thread.
	 * @param label - Self-reported Author label recorded on the optional Comment.
	 * @param body - Optional Markdown reopening Comment.
	 * @returns `{ thread, changed }` where `changed` is `false` if already Open.
	 * @throws {ServiceError} `"not-found"` if missing or never submitted; `"thread-in-completed-review"`
	 *   if the Thread belongs to a Completed Review.
	 */
	reopen(
		threadId: number,
		label: string,
		body?: string,
	): Promise<AuthorStatusResponse>;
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
	const loadedDiffCache: LoadedDiffCache = { current: null };

	const reviewer: ReviewerService = {
		getState: () => loadReviewerState(store),
		getDiff: () =>
			runSyncExclusive(() => computeDiff(store, vcs, loadedDiffCache)),
		getDiffFile: (query) => loadDiffFile(store, vcs, loadedDiffCache, query),
		readFile: (query) => readSnapshotFile(store, vcs, query),
		getTree: (query) => listSnapshotTree(vcs, query),
		createThread: (input) =>
			createThreadWithReview(
				store,
				vcs,
				bus,
				runSyncExclusive,
				loadedDiffCache,
				now,
				newId,
				input,
			),
		addComment: (threadId, body) =>
			addDraftComment(store, bus, now, newId, threadId, body),
		editComment: (commentId, body) =>
			editDraftComment(store, bus, now, commentId, body),
		deleteComment: (commentId) => deleteDraftComment(store, bus, commentId),
		setPendingStatus: (threadId, change) =>
			setThreadPendingStatus(store, bus, threadId, change),
		clearPendingStatus: (threadId) =>
			clearThreadPendingStatus(store, bus, threadId),
		submit: () => submitActiveReview(store, bus, now, newId),
		completeReview: (confirm) => completeActiveReview(store, bus, now, confirm),
	};

	const author: AuthorService = {
		pending: () => runSyncExclusive(() => computeAuthorPending(store, vcs)),
		getThread: (threadId) =>
			runSyncExclusive(() => getAuthorThread(store, vcs, threadId)),
		addComment: (threadId, body, label) =>
			addAuthorComment(store, bus, now, newId, threadId, body, label),
		resolve: (threadId, label, body) =>
			applyAuthorStatusChange(
				store,
				vcs,
				bus,
				runSyncExclusive,
				now,
				newId,
				threadId,
				"resolve",
				label,
				body,
			),
		reopen: (threadId, label, body) =>
			applyAuthorStatusChange(
				store,
				vcs,
				bus,
				runSyncExclusive,
				now,
				newId,
				threadId,
				"reopen",
				label,
				body,
			),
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
 * Mutable cache holding the last loaded `GET ui/diff` rename/base-path map scoped to its Base SHA.
 */
type LoadedDiffCache = {
	current: {
		readonly base: string;
		readonly basePaths: ReadonlyMap<string, string | null>;
	} | null;
};

/**
 * Result of a serialized VCS sync + transactional anchor relocation pass.
 */
type SyncResult = {
	readonly diff: DiffSnapshot;
	readonly review: ReviewRecord | null;
	readonly positions: Record<string, ThreadPosition>;
	readonly snapshotFiles: ReadonlyMap<string, string | null>;
};

/**
 * Computes a snapshot diff against the active Review's pinned Base (or `HEAD`), relocates
 * all Line Thread anchors in one Store transaction, and returns the diff with relocated positions.
 */
async function computeDiff(
	store: Store,
	vcs: Vcs,
	loadedDiffCache: LoadedDiffCache,
): Promise<DiffResponse> {
	const { diff, positions } = await syncAndRelocate(store, vcs);
	loadedDiffCache.current = {
		base: diff.base,
		basePaths: buildLoadedBasePathMap(diff),
	};

	return {
		base: diff.base,
		snapshot: diff.snapshot,
		diff: diff.diff,
		conflicts: diff.conflicts,
		untrackedOverflow: diff.untrackedOverflow,
		positions,
	};
}

/**
 * Loads full unified hunks for one collapsed file from a frozen snapshot ("Load anyway", D4, D6).
 */
async function loadDiffFile(
	store: Store,
	vcs: Vcs,
	loadedDiffCache: LoadedDiffCache,
	query: DiffFileQuery,
): Promise<DiffFileResponse> {
	const review = store.getActiveReview();
	const base =
		review !== null
			? review.baseSha
			: (loadedDiffCache.current?.base ?? (await vcs.currentBase()));
	const baseAvailable = await vcs.baseExists(base);
	if (!baseAvailable) {
		throw new ServiceError(
			"base-missing",
			`Base "${base}" no longer exists in this repository; reload the diff.`,
		);
	}
	const cachedBasePath =
		loadedDiffCache.current?.base === base
			? loadedDiffCache.current.basePaths.get(query.path)
			: undefined;
	const oldPath =
		cachedBasePath !== undefined &&
		cachedBasePath !== null &&
		cachedBasePath !== query.path
			? cachedBasePath
			: undefined;

	const fileDiff = await vcs.diffFile(
		base,
		query.snapshot,
		query.path,
		oldPath,
	);
	if (fileDiff === null) {
		throw new ServiceError(
			"not-found",
			`File "${query.path}" was not found in snapshot diff.`,
		);
	}
	return {
		path: fileDiff.path,
		reviewable: fileDiff.reviewable,
		hunks: fileDiff.hunks,
	};
}

/**
 * Runs `vcs.sync(base)`, loads candidate working-tree blobs from the frozen snapshot tree,
 * relocates all Line Threads of the active Review via `relocateAnchors`, and writes their
 * updated `cur_*` and `outdated` fields in a single Store transaction (T4, T5, D6).
 *
 * Publishes nothing to the EventBus (DESIGN §5.2).
 */
async function syncAndRelocate(store: Store, vcs: Vcs): Promise<SyncResult> {
	const review = store.getActiveReview();
	const base = review !== null ? review.baseSha : await vcs.currentBase();
	const diff = await vcs.sync(base);

	if (review === null) {
		return { diff, review: null, positions: {}, snapshotFiles: new Map() };
	}

	const initialLineThreads = store.listThreads(review.id).filter(isLineThread);
	if (initialLineThreads.length === 0) {
		return { diff, review, positions: {}, snapshotFiles: new Map() };
	}

	// When untracked overflow stopped sync before creating a snapshot tree, preserve existing
	// Thread positions instead of running relocation against an empty snapshot (D4).
	if (diff.untrackedOverflow) {
		const existingPositions: Record<string, ThreadPosition> = {};
		for (const thread of initialLineThreads) {
			existingPositions[String(thread.id)] = {
				path: thread.curPath,
				start: thread.curStart,
				end: thread.curEnd,
				outdated: thread.outdated,
			};
		}
		return {
			diff,
			review,
			positions: existingPositions,
			snapshotFiles: new Map(),
		};
	}

	const candidatePaths = collectRelocationCandidatePaths(
		initialLineThreads,
		diff.renames,
	);
	const snapshotFiles = await readSnapshotCandidateFiles(
		vcs,
		diff.snapshot,
		candidatePaths,
	);

	const positions = store.transaction((tx) => {
		const active = tx.getActiveReview();
		if (active === null || active.id !== review.id) {
			return {};
		}
		const lineThreads = tx.listThreads(review.id).filter(isLineThread);
		if (lineThreads.length === 0) {
			return {};
		}
		const relocations = relocateAnchors(lineThreads.map(toAnchor), {
			renames: diff.renames,
			files: snapshotFiles,
			baseAvailable: diff.diff.kind === "ok",
		});
		tx.setPositions(relocations);

		const map: Record<string, ThreadPosition> = {};
		for (const rel of relocations) {
			map[String(rel.threadId)] = {
				path: rel.curPath,
				start: rel.curStart,
				end: rel.curEnd,
				outdated: rel.outdated,
			};
		}
		return map;
	});

	return { diff, review, positions, snapshotFiles };
}

/**
 * Builds a map from each changed file's current diff path to its path in Base
 * (`null` for newly added files, `oldPath` for renames, `path` otherwise).
 */
function buildLoadedBasePathMap(
	diff: DiffSnapshot,
): Map<string, string | null> {
	const map = new Map<string, string | null>();
	if (diff.diff.kind !== "ok") {
		return map;
	}
	for (const file of diff.diff.files) {
		if (file.status === "added") {
			map.set(file.path, null);
		} else if (file.status === "renamed") {
			map.set(file.path, file.oldPath ?? file.path);
		} else {
			map.set(file.path, file.path);
		}
	}
	return map;
}

/**
 * Collects every unique working-tree path that `relocateAnchors` may inspect for `lineThreads`.
 */
function collectRelocationCandidatePaths(
	lineThreads: readonly LineThreadRecord[],
	renames: ReadonlyMap<string, string>,
): Set<string> {
	const paths = new Set<string>();
	for (const thread of lineThreads) {
		if (thread.side !== "work") {
			continue;
		}
		paths.add(thread.path);
		paths.add(thread.curPath);
		if (thread.basePath !== null) {
			paths.add(thread.basePath);
			const renamed = renames.get(thread.basePath);
			if (renamed !== undefined) {
				paths.add(renamed);
			}
		}
	}
	return paths;
}

/**
 * Reads each candidate path from the frozen `snapshot` tree, mapping binary or missing paths to `null`.
 */
async function readSnapshotCandidateFiles(
	vcs: Vcs,
	snapshot: string,
	candidatePaths: ReadonlySet<string>,
): Promise<Map<string, string | null>> {
	const files = new Map<string, string | null>();
	for (const filePath of candidatePaths) {
		const content = await vcs.readFile(snapshot, filePath, { force: true });
		files.set(filePath, content.kind === "text" ? content.text : null);
	}
	return files;
}

/**
 * Type guard narrowing a `ThreadRecord` to a `LineThreadRecord`.
 */
function isLineThread(thread: ThreadRecord): thread is LineThreadRecord {
	return thread.kind === "line";
}

/**
 * Projects a stored `LineThreadRecord` into the pure `Anchor` input for `relocateAnchors`.
 */
function toAnchor(thread: LineThreadRecord): Anchor {
	return {
		threadId: thread.id,
		side: thread.side,
		path: thread.path,
		basePath: thread.basePath,
		start: thread.start,
		end: thread.end,
		snapshot: thread.snapshot,
		contextBefore: thread.contextBefore,
		contextAfter: thread.contextAfter,
		curPath: thread.curPath,
		curStart: thread.curStart,
		curEnd: thread.curEnd,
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
	const options = { force: query.force === true };
	if (query.side === "work") {
		return vcs.readFile(query.snapshot, query.path, options);
	}
	const review = store.getActiveReview();
	const base = review !== null ? review.baseSha : await vcs.currentBase();
	return vcs.readFile(base, query.path, options);
}

/**
 * Lists every file in the frozen `snapshot` tree, rejecting unknown or invalid snapshot SHAs with 404.
 */
async function listSnapshotTree(
	vcs: Vcs,
	query: TreeQuery,
): Promise<TreeResponse> {
	const exists = await vcs.baseExists(query.snapshot);
	if (!exists) {
		throw new ServiceError(
			"not-found",
			`Snapshot tree "${query.snapshot}" was not found.`,
		);
	}
	const files = await vcs.listFiles(query.snapshot);
	return { snapshot: query.snapshot, files };
}

/**
 * Verifies Base (if starting a Review), creates the Review/Thread/opening Draft in one
 * transaction, immediately syncs and relocates anchors for Line Threads (T4, T5, D6),
 * and publishes invalidations after commit.
 */
async function createThreadWithReview(
	store: Store,
	vcs: Vcs,
	bus: EventBus,
	runSyncExclusive: <T>(fn: () => Promise<T>) => Promise<T>,
	loadedDiffCache: LoadedDiffCache,
	now: () => number,
	newId: () => string,
	input: CreateThreadRequest,
): Promise<ThreadDto> {
	const existingReview = store.getActiveReview();
	const baseToPin =
		existingReview === null ? await resolveBaseForNewReview(vcs, input) : null;
	const effectiveBase = existingReview?.baseSha ?? baseToPin;

	const resolvedBasePath =
		input.kind === "line" && effectiveBase !== null
			? await resolveBasePathForNewThread(
					vcs,
					effectiveBase,
					input,
					loadedDiffCache,
				)
			: null;

	const { thread, reviewStarted } = store.transaction((tx) =>
		insertThreadInTx(tx, now(), newId, input, baseToPin, resolvedBasePath),
	);

	let resultThread = thread;
	if (input.kind === "line") {
		await runSyncExclusive(() => syncAndRelocate(store, vcs));
		const relocated = store.getThread(thread.id);
		if (relocated !== null) {
			resultThread = toThreadDto(relocated, thread.comments);
		}
	}

	if (reviewStarted) {
		bus.publish({ type: "review-changed" });
	}
	bus.publish({ type: "thread-changed", id: resultThread.id });
	bus.publish({ type: "drafts-changed" });

	return resultThread;
}

/**
 * Resolves `basePath` for a newly created Line Thread: uses the client-supplied value when
 * present, otherwise checks the last loaded diff's rename map, falling back to checking Base.
 */
async function resolveBasePathForNewThread(
	vcs: Vcs,
	baseSha: string,
	input: Extract<CreateThreadRequest, { kind: "line" }>,
	loadedDiffCache: LoadedDiffCache,
): Promise<string | null> {
	if (input.basePath !== undefined) {
		return input.basePath;
	}
	if (
		loadedDiffCache.current !== null &&
		loadedDiffCache.current.base === baseSha &&
		loadedDiffCache.current.basePaths.has(input.path)
	) {
		return loadedDiffCache.current.basePaths.get(input.path) ?? null;
	}
	const baseContent = await vcs.readFile(baseSha, input.path, { force: true });
	return baseContent.kind === "missing" ? null : input.path;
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
	resolvedBasePath: string | null,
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
					basePath: resolvedBasePath,
					side: input.side,
					start: input.start,
					end: input.end,
					snapshot: input.snapshot,
					contextBefore: input.contextBefore,
					contextAfter: input.contextAfter,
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
 * Validates and saves a Reviewer's drafted pending status change on a Thread, then publishes
 * invalidations after commit (ST2).
 */
function setThreadPendingStatus(
	store: Store,
	bus: EventBus,
	threadId: number,
	change: PendingStatusChange,
): ThreadDto {
	const updated = store.transaction((tx) => {
		const review = tx.getActiveReview();
		const thread = tx.getThread(threadId);
		if (review === null || thread === null || thread.reviewId !== review.id) {
			throw new ServiceError(
				"not-found",
				`Thread #${threadId} was not found in the active Review.`,
			);
		}
		const comments = tx.listCommentsByThread(threadId);
		const check = checkPendingStatus(
			{ status: thread.status, comments },
			change,
		);
		if (check.kind === "invalid-state") {
			throw new ServiceError("invalid-state", check.message);
		}
		tx.setPendingStatus(threadId, change);
		return toThreadDto({ ...thread, pendingStatus: change }, comments);
	});

	bus.publish({ type: "thread-changed", id: threadId });
	bus.publish({ type: "drafts-changed" });
	return updated;
}

/**
 * Clears a Reviewer's drafted pending status change on a Thread and publishes invalidations
 * after commit if one was set (ST2).
 */
function clearThreadPendingStatus(
	store: Store,
	bus: EventBus,
	threadId: number,
): ThreadDto {
	const { updated, changed } = store.transaction((tx) => {
		const review = tx.getActiveReview();
		const thread = tx.getThread(threadId);
		if (review === null || thread === null || thread.reviewId !== review.id) {
			throw new ServiceError(
				"not-found",
				`Thread #${threadId} was not found in the active Review.`,
			);
		}
		const comments = tx.listCommentsByThread(threadId);
		const hadPending = thread.pendingStatus !== null;
		if (hadPending) {
			tx.setPendingStatus(threadId, null);
		}
		return {
			updated: toThreadDto({ ...thread, pendingStatus: null }, comments),
			changed: hadPending,
		};
	});

	if (changed) {
		bus.publish({ type: "thread-changed", id: threadId });
		bus.publish({ type: "drafts-changed" });
	}
	return updated;
}

/**
 * Atomically marks the active Review as completed (or rejects with `open-threads` when Open
 * Threads remain and `confirm` is `false`), then publishes invalidations after commit (R3–R5).
 */
function completeActiveReview(
	store: Store,
	bus: EventBus,
	now: () => number,
	confirm: boolean,
): CompleteReviewResponse {
	const result = store.transaction((tx) => {
		const review = tx.getActiveReview();
		if (review === null) {
			throw new ServiceError("invalid-state", "No active Review to complete.");
		}
		const { reviewState } = loadReviewBundle(tx, review);
		const plan = planCompletion(reviewState);
		if (plan.openThreadIds.length > 0 && !confirm) {
			throw new ServiceError(
				"open-threads",
				`Review still has ${plan.openThreadIds.length} open Thread(s).`,
				{
					openThreadIds: plan.openThreadIds,
					draftCount: plan.draftCount,
				},
			);
		}
		const completedAt = now();
		tx.completeReview(review.id, completedAt);
		return { reviewId: review.id, completedAt };
	});

	bus.publish({ type: "review-changed" });
	bus.publish({ type: "drafts-changed" });
	return result;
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
 * Syncs, relocates anchors, and computes the Author's to-do list with code excerpts and submitted Comments (P1, P2).
 */
async function computeAuthorPending(
	store: Store,
	vcs: Vcs,
): Promise<AuthorPendingResponse> {
	const review = store.getActiveReview();
	if (review === null) {
		return { kind: "empty", reason: "no-active-review" };
	}

	const { diff, snapshotFiles } = await syncAndRelocate(store, vcs);
	const { threads, commentsByThread, reviewState } = loadReviewBundle(
		store,
		review,
	);
	const todo = authorTodo(reviewState);
	if (todo.kind === "empty") {
		return todo;
	}

	const threadsById = new Map(threads.map((thread) => [thread.id, thread]));
	const linesCache = seedLinesCache(diff.snapshot, snapshotFiles);
	const authorThreads: AuthorThread[] = [];

	for (const threadId of todo.threadIds) {
		const thread = threadsById.get(threadId);
		if (thread === undefined) {
			continue;
		}
		const submitted = (commentsByThread.get(threadId) ?? []).filter(
			(comment) => comment.state === "submitted",
		);
		authorThreads.push(
			await buildAuthorThread(
				vcs,
				review.baseSha,
				diff.snapshot,
				thread,
				submitted,
				linesCache,
			),
		);
	}

	return { kind: "items", threads: authorThreads };
}

/**
 * Syncs, relocates anchors, and returns a single Author-visible Thread with its code excerpt and submitted Comments.
 */
async function getAuthorThread(
	store: Store,
	vcs: Vcs,
	threadId: number,
): Promise<AuthorThread> {
	requireVisibleAuthorThread(store, threadId);
	const { diff, snapshotFiles } = await syncAndRelocate(store, vcs);
	const { review, thread, submittedComments } = requireVisibleAuthorThread(
		store,
		threadId,
	);
	const linesCache = seedLinesCache(diff.snapshot, snapshotFiles);
	return buildAuthorThread(
		vcs,
		review.baseSha,
		diff.snapshot,
		thread,
		submittedComments,
		linesCache,
	);
}

/**
 * Immediately inserts a submitted Author Comment on a visible Thread and publishes after commit.
 */
function addAuthorComment(
	store: Store,
	bus: EventBus,
	now: () => number,
	newId: () => string,
	threadId: number,
	body: string,
	label: string,
): CommentDto {
	const comment = store.transaction((tx) => {
		requireVisibleAuthorThread(tx, threadId);
		return tx.createComment({
			id: newId(),
			threadId,
			role: "author",
			label,
			body,
			state: "submitted",
			submissionId: null,
			createdAt: now(),
		});
	});

	bus.publish({ type: "thread-changed", id: threadId });
	return comment;
}

/**
 * Immediately resolves or reopens a visible Thread (with optional closing/reopening Comment),
 * publishes `thread-changed` after commit, and returns `{ thread, changed }`.
 */
async function applyAuthorStatusChange(
	store: Store,
	vcs: Vcs,
	bus: EventBus,
	runSyncExclusive: <T>(fn: () => Promise<T>) => Promise<T>,
	now: () => number,
	newId: () => string,
	threadId: number,
	change: PendingStatusChange,
	label: string,
	body?: string,
): Promise<AuthorStatusResponse> {
	const committed = store.transaction((tx) => {
		const { review, thread, submittedComments } = requireVisibleAuthorThread(
			tx,
			threadId,
		);
		const { changed } = planAuthorStatus(thread, change);
		const timestamp = now();
		const updatedComments = [...submittedComments];

		if (body !== undefined) {
			updatedComments.push(
				tx.createComment({
					id: newId(),
					threadId,
					role: "author",
					label,
					body,
					state: "submitted",
					submissionId: null,
					createdAt: timestamp,
				}),
			);
		}

		if (changed) {
			if (change === "resolve") {
				tx.updateThreadStatus({
					threadId,
					status: "resolved",
					resolvedByRole: "author",
					resolvedByLabel: label,
					resolvedAt: timestamp,
				});
			} else {
				tx.updateThreadStatus({
					threadId,
					status: "open",
					reopenedAt: timestamp,
				});
			}
		}

		const updatedThread = tx.getThread(threadId);
		if (updatedThread === null) {
			throw new ServiceError(
				"not-found",
				`Thread #${threadId} was not found after status update.`,
			);
		}

		return { review, updatedThread, updatedComments, changed };
	});

	if (committed.changed || body !== undefined) {
		bus.publish({ type: "thread-changed", id: threadId });
	}

	let snapshot: string | null = null;
	let threadForResponse = committed.updatedThread;
	let linesCache = new Map<string, readonly string[] | null>();
	if (committed.updatedThread.kind === "line") {
		const synced = await runSyncExclusive(() => syncAndRelocate(store, vcs));
		snapshot = synced.diff.snapshot;
		linesCache = seedLinesCache(snapshot, synced.snapshotFiles);
		threadForResponse = store.getThread(threadId) ?? committed.updatedThread;
	}

	const authorThread = await buildAuthorThread(
		vcs,
		committed.review.baseSha,
		snapshot,
		threadForResponse,
		committed.updatedComments,
		linesCache,
	);
	return { thread: authorThread, changed: committed.changed };
}

/**
 * Verifies that `threadId` exists, belongs to the active Review (not a Completed Review),
 * and has at least one submitted Comment so it is visible to Authors.
 */
function requireVisibleAuthorThread(
	store: StoreRead,
	threadId: number,
): {
	readonly review: ReviewRecord;
	readonly thread: ThreadRecord;
	readonly submittedComments: readonly CommentRecord[];
} {
	const thread = store.getThread(threadId);
	if (thread === null) {
		throw new ServiceError("not-found", `Thread #${threadId} was not found.`);
	}
	const review = store.getReview(thread.reviewId);
	if (review === null) {
		throw new ServiceError("not-found", `Thread #${threadId} was not found.`);
	}
	if (review.completedAt !== null) {
		throw new ServiceError(
			"thread-in-completed-review",
			`Thread #${threadId} belongs to a Completed Review.`,
		);
	}
	const submittedComments = store
		.listCommentsByThread(threadId)
		.filter((comment) => comment.state === "submitted");
	// Never-submitted Draft Threads are invisible to Authors (S1, DESIGN §5.6).
	if (submittedComments.length === 0) {
		throw new ServiceError("not-found", `Thread #${threadId} was not found.`);
	}
	return { review, thread, submittedComments };
}

/**
 * Projects a stored Thread and its submitted Comments into an `AuthorThread`, loading the
 * current code excerpt from `snapshot` (or `baseSha`) when the Thread is a non-Outdated Line Thread.
 */
async function buildAuthorThread(
	vcs: Vcs,
	baseSha: string,
	snapshot: string | null,
	thread: ThreadRecord,
	submittedComments: readonly CommentRecord[],
	linesCache: Map<string, readonly string[] | null>,
): Promise<AuthorThread> {
	const waiting = waitingOn({
		status: thread.status,
		comments: submittedComments,
	});

	if (thread.kind === "workspace") {
		return {
			id: thread.id,
			anchor: "workspace",
			outdated: false,
			code: null,
			status: thread.status,
			waitingOn: waiting,
			comments: [...submittedComments],
		};
	}

	const code = await readAuthorThreadCode(
		vcs,
		baseSha,
		snapshot,
		thread,
		linesCache,
	);
	return {
		id: thread.id,
		anchor: {
			path: thread.curPath,
			side: thread.side,
			start: thread.curStart,
			end: thread.curEnd,
		},
		outdated: thread.outdated,
		code,
		status: thread.status,
		waitingOn: waiting,
		comments: [...submittedComments],
	};
}

/**
 * Extracts `{ before, lines, after }` from the synced tree for a non-Outdated Line Thread,
 * falling back to `{ snapshot }` when the Thread is Outdated or the target file cannot be read.
 */
async function readAuthorThreadCode(
	vcs: Vcs,
	baseSha: string,
	snapshot: string | null,
	thread: LineThreadRecord,
	linesCache: Map<string, readonly string[] | null>,
): Promise<AuthorThreadCode> {
	if (thread.outdated) {
		return { snapshot: [...thread.snapshot] };
	}
	const treeish = thread.side === "base" ? baseSha : snapshot;
	if (treeish === null) {
		return { snapshot: [...thread.snapshot] };
	}

	const cacheKey = `${treeish}:${thread.curPath}`;
	let fileLines = linesCache.get(cacheKey);
	if (fileLines === undefined) {
		const content = await vcs.readFile(treeish, thread.curPath, {
			force: true,
		});
		fileLines = content.kind === "text" ? splitFileLines(content.text) : null;
		linesCache.set(cacheKey, fileLines);
	}

	if (
		fileLines === null ||
		thread.curStart < 1 ||
		thread.curEnd < thread.curStart ||
		thread.curEnd > fileLines.length
	) {
		return { snapshot: [...thread.snapshot] };
	}

	const beforeStart = Math.max(0, thread.curStart - 1 - ANCHOR_CONTEXT_LINES);
	return {
		before: fileLines.slice(beforeStart, thread.curStart - 1),
		lines: fileLines.slice(thread.curStart - 1, thread.curEnd),
		after: fileLines.slice(thread.curEnd, thread.curEnd + ANCHOR_CONTEXT_LINES),
	};
}

/**
 * Pre-populates a `linesCache` from working-tree file contents already read during sync.
 */
function seedLinesCache(
	snapshot: string,
	snapshotFiles: ReadonlyMap<string, string | null>,
): Map<string, readonly string[] | null> {
	const cache = new Map<string, readonly string[] | null>();
	for (const [filePath, text] of snapshotFiles) {
		cache.set(
			`${snapshot}:${filePath}`,
			text === null ? null : splitFileLines(text),
		);
	}
	return cache;
}

/**
 * Splits UTF-8 file text into lines while normalizing CRLF and ignoring a single trailing newline.
 */
function splitFileLines(text: string): readonly string[] {
	if (text.length === 0) {
		return [];
	}
	const normalized = text.replaceAll("\r\n", "\n");
	const withoutTrailing = normalized.endsWith("\n")
		? normalized.slice(0, -1)
		: normalized;
	return withoutTrailing.split("\n");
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
