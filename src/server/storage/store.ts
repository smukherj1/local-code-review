import { chmod, mkdir } from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { PendingStatusChange, Relocation } from "../../shared/index.js";
import { applyMigrations } from "./migrations.js";
import {
	mapCommentRow,
	mapReviewRow,
	mapSubmissionRow,
	mapThreadRow,
	type SqlRow,
} from "./rows.js";
import {
	type CommentRecord,
	type CreateCommentInput,
	type CreateReviewInput,
	type CreateSubmissionInput,
	type CreateThreadInput,
	type ReviewRecord,
	type Store,
	StoreError,
	type StoreRead,
	type StoreTx,
	type SubmissionRecord,
	type ThreadRecord,
	type UpdateThreadStatusInput,
} from "./types.js";

/** SQLite database filename stored inside the Workspace data directory. */
const DB_FILENAME = "lcr.db";

/** Required POSIX mode (`0700`) for the per-Workspace data directory (DS4). */
const DATA_DIR_MODE = 0o700;

/** SQLite busy timeout in milliseconds before returning SQLITE_BUSY. */
const BUSY_TIMEOUT_MS = 5_000;

/** Name of the monotonic sequence row used for Workspace-wide Thread ids. */
const THREAD_ID_SEQUENCE_NAME = "thread_id";

/** Tracks whether `process.emitWarning` has already been wrapped to drop the SQLite warning. */
let sqliteWarningPatched = false;

/** Cached dynamic import of `node:sqlite` so warning suppression runs first. */
let sqliteModulePromise: Promise<typeof import("node:sqlite")> | null = null;

/**
 * Opens (or initializes) `<dataDir>/lcr.db`, configures WAL durability PRAGMAs,
 * applies pending schema migrations, and returns a `Store` handle.
 *
 * Precondition: `dataDir` is a valid path for this Workspace's storage directory.
 * Side effects: Creates `dataDir` with mode `0700`, patches `process.emitWarning` once to
 * suppress the `node:sqlite` `ExperimentalWarning`, loads `node:sqlite` dynamically, and
 * creates or migrates `<dataDir>/lcr.db`.
 *
 * @param dataDir - Absolute or relative path to the Workspace data directory.
 * @returns An initialized `Store` whose `transaction()` method is the sole write gateway.
 * @throws {StoreError} With `"open-failed"`, `"db-too-new"`, or `"migration-failed"`.
 */
export async function openStore(dataDir: string): Promise<Store> {
	await ensureDataDir(dataDir);
	const sqlite = await loadSqliteModule();
	const dbPath = path.join(dataDir, DB_FILENAME);
	return openDatabase(sqlite.DatabaseSync, dbPath);
}

/**
 * Compiled SQLite read statements shared across `Store` and `StoreTx`.
 */
type ReadStatements = {
	readonly getActiveReview: StatementSync;
	readonly getReview: StatementSync;
	readonly listReviews: StatementSync;
	readonly getThread: StatementSync;
	readonly listThreads: StatementSync;
	readonly getComment: StatementSync;
	readonly listCommentsByThread: StatementSync;
	readonly listCommentsByReview: StatementSync;
	readonly getSubmission: StatementSync;
	readonly listSubmissions: StatementSync;
};

/**
 * Compiled SQLite write statements used only inside `Store.transaction`.
 */
type WriteStatements = {
	readonly nextThreadId: StatementSync;
	readonly createReview: StatementSync;
	readonly completeReview: StatementSync;
	readonly deleteReview: StatementSync;
	readonly createThread: StatementSync;
	readonly deleteThread: StatementSync;
	readonly resolveThread: StatementSync;
	readonly reopenThread: StatementSync;
	readonly setPendingStatus: StatementSync;
	readonly setPosition: StatementSync;
	readonly createComment: StatementSync;
	readonly updateCommentBody: StatementSync;
	readonly deleteComment: StatementSync;
	readonly submitComment: StatementSync;
	readonly createSubmission: StatementSync;
};

/**
 * Wrapper helper running a transaction-scoped Store mutation with active-handle validation.
 */
type TxRunner = <T>(context: string, fn: () => T) => T;

/**
 * Ensures `dataDir` exists and enforces POSIX permissions `0700` regardless of `umask`.
 */
async function ensureDataDir(dataDir: string): Promise<void> {
	try {
		await mkdir(dataDir, { recursive: true, mode: DATA_DIR_MODE });
		await chmod(dataDir, DATA_DIR_MODE);
	} catch (error) {
		throw new StoreError(
			"open-failed",
			`Failed to prepare storage directory "${dataDir}" with mode 0700.`,
			{ cause: error },
		);
	}
}

/**
 * Installs the `process.emitWarning` filter (if needed) before dynamically importing `node:sqlite`.
 */
function loadSqliteModule(): Promise<typeof import("node:sqlite")> {
	suppressSqliteExperimentalWarning();
	if (sqliteModulePromise === null) {
		sqliteModulePromise = import("node:sqlite").catch((error) => {
			sqliteModulePromise = null;
			throw new StoreError(
				"open-failed",
				"Failed to load built-in node:sqlite module.",
				{ cause: error },
			);
		});
	}
	return sqliteModulePromise;
}

/**
 * Wraps `process.emitWarning` once to silence the `ExperimentalWarning` emitted when
 * `node:sqlite` loads, forwarding all other warnings untouched.
 */
function suppressSqliteExperimentalWarning(): void {
	if (sqliteWarningPatched) {
		return;
	}
	sqliteWarningPatched = true;

	const originalEmitWarning = process.emitWarning;
	process.emitWarning = function patchedEmitWarning(
		warning: string | Error,
		...args: unknown[]
	): void {
		if (isSqliteExperimentalWarning(warning, args[0])) {
			return;
		}
		Reflect.apply(originalEmitWarning, process, [warning, ...args]);
	} as typeof process.emitWarning;
}

/**
 * Returns `true` only for Node's `node:sqlite` `ExperimentalWarning`.
 */
function isSqliteExperimentalWarning(
	warning: string | Error,
	typeOrOptions: unknown,
): boolean {
	const message = typeof warning === "string" ? warning : warning.message;
	if (!message.includes("SQLite")) {
		return false;
	}

	if (typeof warning !== "string") {
		return warning.name === "ExperimentalWarning";
	}
	if (typeof typeOrOptions === "string") {
		return typeOrOptions === "ExperimentalWarning";
	}
	if (
		typeof typeOrOptions === "object" &&
		typeOrOptions !== null &&
		"type" in typeOrOptions
	) {
		return (
			(typeOrOptions as { readonly type?: unknown }).type ===
			"ExperimentalWarning"
		);
	}
	return false;
}

/**
 * Opens the SQLite connection, configures PRAGMAs, applies migrations, and constructs `Store`.
 */
function openDatabase(
	DatabaseCtor: typeof import("node:sqlite").DatabaseSync,
	dbPath: string,
): Store {
	let db: DatabaseSync;
	try {
		db = new DatabaseCtor(dbPath, {
			timeout: BUSY_TIMEOUT_MS,
			enableForeignKeyConstraints: true,
		});
	} catch (error) {
		throw new StoreError(
			"open-failed",
			`Failed to open SQLite database at "${dbPath}".`,
			{ cause: error },
		);
	}

	try {
		db.exec(
			`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}; PRAGMA foreign_keys = ON;`,
		);
		applyMigrations(db, dbPath);
		return buildStore(db, dbPath);
	} catch (error) {
		if (db.isOpen) {
			try {
				db.close();
			} catch {
				// Preserve the primary failure when closing the database also errors.
			}
		}
		if (error instanceof StoreError) {
			throw error;
		}
		throw new StoreError(
			"open-failed",
			`Failed to initialize SQLite database at "${dbPath}".`,
			{ cause: error },
		);
	}
}

/**
 * Wires prepared statements, read queries, and transactional write handles into a `Store`.
 */
function buildStore(db: DatabaseSync, dbPath: string): Store {
	const readStmts = prepareReadStatements(db);
	const writeStmts = prepareWriteStatements(db);
	const readSurface = createReadSurface(readStmts, dbPath);
	let transactionDepth = 0;
	let nextSavepointId = 0;

	function transaction<T>(fn: (tx: StoreTx) => T): T {
		const depth = transactionDepth;
		const savepointName =
			depth === 0 ? null : `lcr_sp_${String(++nextSavepointId)}`;
		beginTransactionLevel(db, dbPath, savepointName);
		transactionDepth = depth + 1;
		let handleActive = true;

		const txSurface = createTxSurface(
			writeStmts,
			readSurface,
			dbPath,
			() => handleActive,
		);

		let result: T;
		try {
			result = fn(txSurface);
		} catch (error) {
			handleActive = false;
			transactionDepth = depth;
			rollbackTransactionLevel(db, dbPath, savepointName);
			throw error;
		}

		if (isPromiseLike(result)) {
			// Prevent an unhandled rejection if the async callback rejected before returning.
			result.then(undefined, () => {});
			handleActive = false;
			transactionDepth = depth;
			rollbackTransactionLevel(db, dbPath, savepointName);
			throw new StoreError(
				"transaction-failed",
				`Store.transaction callback must be synchronous; received a Promise/thenable for "${dbPath}".`,
			);
		}

		handleActive = false;
		try {
			commitTransactionLevel(db, dbPath, savepointName);
		} finally {
			transactionDepth = depth;
		}
		return result;
	}

	return {
		...readSurface,
		transaction,
		close: () => closeDatabase(db, dbPath),
	};
}

/**
 * Idempotently closes an open SQLite database connection.
 */
function closeDatabase(db: DatabaseSync, dbPath: string): void {
	if (!db.isOpen) {
		return;
	}
	try {
		db.close();
	} catch (error) {
		throw new StoreError(
			"query-failed",
			`Failed to close SQLite database at "${dbPath}".`,
			{ cause: error },
		);
	}
}

/**
 * Compiles all read SQL statements once per database connection.
 */
function prepareReadStatements(db: DatabaseSync): ReadStatements {
	return {
		getActiveReview: db.prepare(
			"SELECT id, base_sha, started_at, completed_at FROM reviews WHERE completed_at IS NULL",
		),
		getReview: db.prepare(
			"SELECT id, base_sha, started_at, completed_at FROM reviews WHERE id = ?",
		),
		listReviews: db.prepare(
			"SELECT id, base_sha, started_at, completed_at FROM reviews ORDER BY started_at ASC, rowid ASC",
		),
		getThread: db.prepare(
			'SELECT id, review_id, kind, path, base_path, side, start, "end", snapshot, context_before, context_after, cur_path, cur_start, cur_end, outdated, status, resolved_by_role, resolved_by_label, resolved_at, reopened_at, pending_status FROM threads WHERE id = ?',
		),
		listThreads: db.prepare(
			'SELECT id, review_id, kind, path, base_path, side, start, "end", snapshot, context_before, context_after, cur_path, cur_start, cur_end, outdated, status, resolved_by_role, resolved_by_label, resolved_at, reopened_at, pending_status FROM threads WHERE review_id = ? ORDER BY id ASC',
		),
		getComment: db.prepare(
			"SELECT id, thread_id, role, label, body, state, submission_id, created_at, updated_at FROM comments WHERE id = ?",
		),
		listCommentsByThread: db.prepare(`
			SELECT c.id, c.thread_id, c.role, c.label, c.body, c.state, c.submission_id, c.created_at, c.updated_at
			FROM comments c
			LEFT JOIN submissions s ON s.id = c.submission_id
			WHERE c.thread_id = ?
			ORDER BY
				CASE WHEN c.state = 'submitted' THEN 0 ELSE 1 END ASC,
				COALESCE(s.submitted_at, c.created_at) ASC,
				c.created_at ASC,
				c.rowid ASC
		`),
		listCommentsByReview: db.prepare(`
			SELECT c.id, c.thread_id, c.role, c.label, c.body, c.state, c.submission_id, c.created_at, c.updated_at
			FROM comments c
			JOIN threads t ON t.id = c.thread_id
			LEFT JOIN submissions s ON s.id = c.submission_id
			WHERE t.review_id = ?
			ORDER BY
				c.thread_id ASC,
				CASE WHEN c.state = 'submitted' THEN 0 ELSE 1 END ASC,
				COALESCE(s.submitted_at, c.created_at) ASC,
				c.created_at ASC,
				c.rowid ASC
		`),
		getSubmission: db.prepare(
			"SELECT id, review_id, submitted_at FROM submissions WHERE id = ?",
		),
		listSubmissions: db.prepare(
			"SELECT id, review_id, submitted_at FROM submissions WHERE review_id = ? ORDER BY submitted_at ASC, rowid ASC",
		),
	};
}

/**
 * Compiles all write SQL statements once per database connection.
 */
function prepareWriteStatements(db: DatabaseSync): WriteStatements {
	return {
		nextThreadId: db.prepare(
			"UPDATE sequences SET next_value = next_value + 1 WHERE name = ? RETURNING next_value - 1 AS id",
		),
		createReview: db.prepare(
			"INSERT INTO reviews (id, base_sha, started_at, completed_at) VALUES (?, ?, ?, NULL)",
		),
		completeReview: db.prepare(
			"UPDATE reviews SET completed_at = ? WHERE id = ? AND completed_at IS NULL",
		),
		deleteReview: db.prepare("DELETE FROM reviews WHERE id = ?"),
		createThread: db.prepare(`
			INSERT INTO threads (
				id, review_id, kind, path, base_path, side, start, "end",
				snapshot, context_before, context_after,
				cur_path, cur_start, cur_end, outdated,
				status, resolved_by_role, resolved_by_label, resolved_at, reopened_at, pending_status
			) VALUES (
				?, ?, ?, ?, ?, ?, ?, ?,
				?, ?, ?,
				?, ?, ?, ?,
				'open', NULL, NULL, NULL, NULL, NULL
			)
		`),
		deleteThread: db.prepare("DELETE FROM threads WHERE id = ?"),
		resolveThread: db.prepare(
			"UPDATE threads SET status = 'resolved', resolved_by_role = ?, resolved_by_label = ?, resolved_at = ? WHERE id = ?",
		),
		reopenThread: db.prepare(
			"UPDATE threads SET status = 'open', resolved_by_role = NULL, resolved_by_label = NULL, resolved_at = NULL, reopened_at = ? WHERE id = ?",
		),
		setPendingStatus: db.prepare(
			"UPDATE threads SET pending_status = ? WHERE id = ?",
		),
		setPosition: db.prepare(
			"UPDATE threads SET cur_path = ?, cur_start = ?, cur_end = ?, outdated = ? WHERE id = ? AND kind = 'line'",
		),
		createComment: db.prepare(
			"INSERT INTO comments (id, thread_id, role, label, body, state, submission_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
		),
		updateCommentBody: db.prepare(
			"UPDATE comments SET body = ?, updated_at = ? WHERE id = ?",
		),
		deleteComment: db.prepare("DELETE FROM comments WHERE id = ?"),
		submitComment: db.prepare(
			"UPDATE comments SET state = 'submitted', submission_id = ? WHERE id = ? AND state = 'draft' AND role = 'reviewer'",
		),
		createSubmission: db.prepare(
			"INSERT INTO submissions (id, review_id, submitted_at) VALUES (?, ?, ?)",
		),
	};
}

/**
 * Builds the `StoreRead` methods backed by compiled read statements.
 */
function createReadSurface(stmts: ReadStatements, dbPath: string): StoreRead {
	return {
		getActiveReview: () =>
			queryOne(
				`read active review from "${dbPath}"`,
				stmts.getActiveReview,
				[],
				mapReviewRow,
			),
		getReview: (reviewId) =>
			queryOne(
				`read review "${reviewId}" from "${dbPath}"`,
				stmts.getReview,
				[reviewId],
				mapReviewRow,
			),
		listReviews: () =>
			queryAll(
				`list reviews from "${dbPath}"`,
				stmts.listReviews,
				[],
				mapReviewRow,
			),
		getThread: (threadId) =>
			queryOne(
				`read thread #${threadId} from "${dbPath}"`,
				stmts.getThread,
				[threadId],
				mapThreadRow,
			),
		listThreads: (reviewId) =>
			queryAll(
				`list threads for review "${reviewId}" from "${dbPath}"`,
				stmts.listThreads,
				[reviewId],
				mapThreadRow,
			),
		getComment: (commentId) =>
			queryOne(
				`read comment "${commentId}" from "${dbPath}"`,
				stmts.getComment,
				[commentId],
				mapCommentRow,
			),
		listCommentsByThread: (threadId) =>
			queryAll(
				`list comments for thread #${threadId} from "${dbPath}"`,
				stmts.listCommentsByThread,
				[threadId],
				mapCommentRow,
			),
		listCommentsByReview: (reviewId) =>
			queryAll(
				`list comments for review "${reviewId}" from "${dbPath}"`,
				stmts.listCommentsByReview,
				[reviewId],
				mapCommentRow,
			),
		getSubmission: (submissionId) =>
			queryOne(
				`read submission "${submissionId}" from "${dbPath}"`,
				stmts.getSubmission,
				[submissionId],
				mapSubmissionRow,
			),
		listSubmissions: (reviewId) =>
			queryAll(
				`list submissions for review "${reviewId}" from "${dbPath}"`,
				stmts.listSubmissions,
				[reviewId],
				mapSubmissionRow,
			),
	};
}

/**
 * Executes a prepared single-row SELECT and maps it with `mapRow`.
 */
function queryOne<T>(
	context: string,
	stmt: StatementSync,
	params: readonly (string | number)[],
	mapRow: (row: SqlRow) => T,
): T | null {
	return runStoreOp(context, () => {
		const row = stmt.get(...params) as SqlRow | undefined;
		return row === undefined ? null : mapRow(row);
	});
}

/**
 * Executes a prepared multi-row SELECT and maps every row with `mapRow`.
 */
function queryAll<T>(
	context: string,
	stmt: StatementSync,
	params: readonly (string | number)[],
	mapRow: (row: SqlRow) => T,
): T[] {
	return runStoreOp(context, () => {
		const rows = stmt.all(...params) as SqlRow[];
		return rows.map(mapRow);
	});
}

/**
 * Builds a transaction-scoped `StoreTx` handle guarded by `isActive()`.
 */
function createTxSurface(
	stmts: WriteStatements,
	readSurface: StoreRead,
	dbPath: string,
	isActive: () => boolean,
): StoreTx {
	const runTxOp: TxRunner = (context, fn) => {
		if (!isActive()) {
			throw new StoreError(
				"transaction-failed",
				`StoreTx handle for "${dbPath}" cannot be used after its transaction has ended.`,
			);
		}
		return runStoreOp(context, fn);
	};

	return {
		...createTxReadDelegates(readSurface, runTxOp),
		...createReviewWriteMethods(stmts, dbPath, runTxOp),
		...createThreadWriteMethods(stmts, dbPath, runTxOp),
		...createCommentAndSubmissionMethods(stmts, dbPath, runTxOp),
	};
}

/**
 * Wraps `StoreRead` methods so they reject once the enclosing transaction handle expires.
 */
function createTxReadDelegates(
	readSurface: StoreRead,
	runTxOp: TxRunner,
): StoreRead {
	return {
		getActiveReview: () =>
			runTxOp("read active review in transaction", () =>
				readSurface.getActiveReview(),
			),
		getReview: (reviewId) =>
			runTxOp("read review in transaction", () =>
				readSurface.getReview(reviewId),
			),
		listReviews: () =>
			runTxOp("list reviews in transaction", () => readSurface.listReviews()),
		getThread: (threadId) =>
			runTxOp("read thread in transaction", () =>
				readSurface.getThread(threadId),
			),
		listThreads: (reviewId) =>
			runTxOp("list threads in transaction", () =>
				readSurface.listThreads(reviewId),
			),
		getComment: (commentId) =>
			runTxOp("read comment in transaction", () =>
				readSurface.getComment(commentId),
			),
		listCommentsByThread: (threadId) =>
			runTxOp("list thread comments in transaction", () =>
				readSurface.listCommentsByThread(threadId),
			),
		listCommentsByReview: (reviewId) =>
			runTxOp("list review comments in transaction", () =>
				readSurface.listCommentsByReview(reviewId),
			),
		getSubmission: (submissionId) =>
			runTxOp("read submission in transaction", () =>
				readSurface.getSubmission(submissionId),
			),
		listSubmissions: (reviewId) =>
			runTxOp("list submissions in transaction", () =>
				readSurface.listSubmissions(reviewId),
			),
	};
}

/**
 * Builds Review-related transactional write methods.
 */
function createReviewWriteMethods(
	stmts: WriteStatements,
	dbPath: string,
	runTxOp: TxRunner,
): Pick<StoreTx, "createReview" | "completeReview" | "deleteReview"> {
	return {
		createReview(input: CreateReviewInput): ReviewRecord {
			return runTxOp(`create review "${input.id}" in "${dbPath}"`, () => {
				stmts.createReview.run(input.id, input.baseSha, input.startedAt);
				return {
					id: input.id,
					baseSha: input.baseSha,
					startedAt: input.startedAt,
					completedAt: null,
				};
			});
		},

		completeReview(reviewId: string, completedAt: number): boolean {
			return runTxOp(`complete review "${reviewId}" in "${dbPath}"`, () => {
				const result = stmts.completeReview.run(completedAt, reviewId);
				return Number(result.changes) > 0;
			});
		},

		deleteReview(reviewId: string): boolean {
			return runTxOp(`delete review "${reviewId}" in "${dbPath}"`, () => {
				const result = stmts.deleteReview.run(reviewId);
				return Number(result.changes) > 0;
			});
		},
	};
}

/**
 * Builds Thread-related transactional write methods.
 */
function createThreadWriteMethods(
	stmts: WriteStatements,
	dbPath: string,
	runTxOp: TxRunner,
): Pick<
	StoreTx,
	| "nextThreadId"
	| "createThread"
	| "deleteThread"
	| "updateThreadStatus"
	| "setPendingStatus"
	| "setPositions"
> {
	return {
		nextThreadId(): number {
			return runTxOp(`allocate next thread id in "${dbPath}"`, () => {
				const row = stmts.nextThreadId.get(THREAD_ID_SEQUENCE_NAME) as
					| { readonly id?: unknown }
					| undefined;
				const id = row?.id;
				if (typeof id !== "number" || !Number.isInteger(id) || id < 1) {
					throw new StoreError(
						"corrupt-data",
						`Missing or invalid "${THREAD_ID_SEQUENCE_NAME}" sequence value in "${dbPath}".`,
					);
				}
				return id;
			});
		},

		createThread(input: CreateThreadInput): ThreadRecord {
			return runTxOp(`create thread #${input.id} in "${dbPath}"`, () =>
				input.kind === "workspace"
					? insertWorkspaceThread(stmts, input)
					: insertLineThread(stmts, input),
			);
		},

		deleteThread(threadId: number): boolean {
			return runTxOp(`delete thread #${threadId} in "${dbPath}"`, () => {
				const result = stmts.deleteThread.run(threadId);
				return Number(result.changes) > 0;
			});
		},

		updateThreadStatus(input: UpdateThreadStatusInput): boolean {
			return runTxOp(
				`update status of thread #${input.threadId} in "${dbPath}"`,
				() => {
					const result =
						input.status === "resolved"
							? stmts.resolveThread.run(
									input.resolvedByRole,
									input.resolvedByLabel,
									input.resolvedAt,
									input.threadId,
								)
							: stmts.reopenThread.run(input.reopenedAt, input.threadId);
					return Number(result.changes) > 0;
				},
			);
		},

		setPendingStatus(
			threadId: number,
			pendingStatus: PendingStatusChange | null,
		): boolean {
			return runTxOp(
				`update pending status of thread #${threadId} in "${dbPath}"`,
				() => {
					const result = stmts.setPendingStatus.run(pendingStatus, threadId);
					return Number(result.changes) > 0;
				},
			);
		},

		setPositions(relocations: readonly Relocation[]): void {
			runTxOp(`update relocated thread positions in "${dbPath}"`, () => {
				for (const relocation of relocations) {
					stmts.setPosition.run(
						relocation.curPath,
						relocation.curStart,
						relocation.curEnd,
						relocation.outdated ? 1 : 0,
						relocation.threadId,
					);
				}
			});
		},
	};
}

/**
 * Builds Comment and Submission transactional write methods.
 */
function createCommentAndSubmissionMethods(
	stmts: WriteStatements,
	dbPath: string,
	runTxOp: TxRunner,
): Pick<
	StoreTx,
	| "createComment"
	| "updateCommentBody"
	| "deleteComment"
	| "submitComments"
	| "createSubmission"
> {
	return {
		createComment(input: CreateCommentInput): CommentRecord {
			const updatedAt = input.updatedAt ?? input.createdAt;
			return runTxOp(`create comment "${input.id}" in "${dbPath}"`, () => {
				stmts.createComment.run(
					input.id,
					input.threadId,
					input.role,
					input.label,
					input.body,
					input.state,
					input.submissionId,
					input.createdAt,
					updatedAt,
				);
				return {
					id: input.id,
					threadId: input.threadId,
					role: input.role,
					label: input.label,
					body: input.body,
					state: input.state,
					submissionId: input.submissionId,
					createdAt: input.createdAt,
					updatedAt,
				};
			});
		},

		updateCommentBody(
			commentId: string,
			body: string,
			updatedAt: number,
		): boolean {
			return runTxOp(`update comment "${commentId}" in "${dbPath}"`, () => {
				const result = stmts.updateCommentBody.run(body, updatedAt, commentId);
				return Number(result.changes) > 0;
			});
		},

		deleteComment(commentId: string): boolean {
			return runTxOp(`delete comment "${commentId}" in "${dbPath}"`, () => {
				const result = stmts.deleteComment.run(commentId);
				return Number(result.changes) > 0;
			});
		},

		submitComments(
			commentIds: readonly string[],
			submissionId: string,
		): number {
			return runTxOp(
				`submit ${commentIds.length} comments under submission "${submissionId}" in "${dbPath}"`,
				() => {
					let submitted = 0;
					for (const commentId of commentIds) {
						const result = stmts.submitComment.run(submissionId, commentId);
						submitted += Number(result.changes);
					}
					return submitted;
				},
			);
		},

		createSubmission(input: CreateSubmissionInput): SubmissionRecord {
			return runTxOp(`create submission "${input.id}" in "${dbPath}"`, () => {
				stmts.createSubmission.run(input.id, input.reviewId, input.submittedAt);
				return {
					id: input.id,
					reviewId: input.reviewId,
					submittedAt: input.submittedAt,
				};
			});
		},
	};
}

/**
 * Inserts a Workspace Thread row and returns its initial persisted record.
 */
function insertWorkspaceThread(
	stmts: WriteStatements,
	input: Extract<CreateThreadInput, { readonly kind: "workspace" }>,
): ThreadRecord {
	stmts.createThread.run(
		input.id,
		input.reviewId,
		"workspace",
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		0,
	);
	return {
		id: input.id,
		reviewId: input.reviewId,
		kind: "workspace",
		status: "open",
		resolvedByRole: null,
		resolvedByLabel: null,
		resolvedAt: null,
		reopenedAt: null,
		pendingStatus: null,
	};
}

/**
 * Inserts a Line Thread row and returns a defensive `ThreadRecord` copy.
 */
function insertLineThread(
	stmts: WriteStatements,
	input: Extract<CreateThreadInput, { readonly kind: "line" }>,
): ThreadRecord {
	const curPath = input.curPath ?? input.path;
	const curStart = input.curStart ?? input.start;
	const curEnd = input.curEnd ?? input.end;
	const outdated = input.outdated ?? false;

	stmts.createThread.run(
		input.id,
		input.reviewId,
		"line",
		input.path,
		input.basePath,
		input.side,
		input.start,
		input.end,
		JSON.stringify(input.snapshot),
		JSON.stringify(input.contextBefore),
		JSON.stringify(input.contextAfter),
		curPath,
		curStart,
		curEnd,
		outdated ? 1 : 0,
	);

	return {
		id: input.id,
		reviewId: input.reviewId,
		kind: "line",
		path: input.path,
		basePath: input.basePath,
		side: input.side,
		start: input.start,
		end: input.end,
		snapshot: [...input.snapshot],
		contextBefore: [...input.contextBefore],
		contextAfter: [...input.contextAfter],
		curPath,
		curStart,
		curEnd,
		outdated,
		status: "open",
		resolvedByRole: null,
		resolvedByLabel: null,
		resolvedAt: null,
		reopenedAt: null,
		pendingStatus: null,
	};
}

/**
 * Runs a Store query or mutation, preserving `StoreError` and wrapping SQLite failures.
 */
function runStoreOp<T>(context: string, fn: () => T): T {
	try {
		return fn();
	} catch (error) {
		if (error instanceof StoreError) {
			throw error;
		}
		throw new StoreError("query-failed", `Failed to ${context}.`, {
			cause: error,
		});
	}
}

/**
 * Starts a top-level `BEGIN IMMEDIATE` transaction or nested `SAVEPOINT`.
 */
function beginTransactionLevel(
	db: DatabaseSync,
	dbPath: string,
	savepointName: string | null,
): void {
	try {
		db.exec(
			savepointName === null
				? "BEGIN IMMEDIATE;"
				: `SAVEPOINT ${savepointName};`,
		);
	} catch (error) {
		throw new StoreError(
			"transaction-failed",
			`Failed to begin SQLite transaction for "${dbPath}".`,
			{ cause: error },
		);
	}
}

/**
 * Commits a top-level transaction or releases a nested `SAVEPOINT`.
 */
function commitTransactionLevel(
	db: DatabaseSync,
	dbPath: string,
	savepointName: string | null,
): void {
	try {
		db.exec(
			savepointName === null
				? "COMMIT;"
				: `RELEASE SAVEPOINT ${savepointName};`,
		);
	} catch (error) {
		if (db.isTransaction) {
			try {
				execRollbackSql(db, savepointName);
			} catch {
				// Preserve the primary commit error.
			}
		}
		throw new StoreError(
			"transaction-failed",
			`Failed to commit SQLite transaction for "${dbPath}".`,
			{ cause: error },
		);
	}
}

/**
 * Rolls back a top-level transaction or nested `SAVEPOINT`.
 */
function rollbackTransactionLevel(
	db: DatabaseSync,
	dbPath: string,
	savepointName: string | null,
): void {
	if (!db.isOpen || !db.isTransaction) {
		return;
	}
	try {
		execRollbackSql(db, savepointName);
	} catch (error) {
		throw new StoreError(
			"transaction-failed",
			`Failed to roll back SQLite transaction for "${dbPath}".`,
			{ cause: error },
		);
	}
}

/**
 * Issues the SQLite rollback statement for either top-level transactions or savepoints.
 */
function execRollbackSql(db: DatabaseSync, savepointName: string | null): void {
	db.exec(
		savepointName === null
			? "ROLLBACK;"
			: `ROLLBACK TO SAVEPOINT ${savepointName}; RELEASE SAVEPOINT ${savepointName};`,
	);
}

/**
 * Detects Promises or thenables returned erroneously from a synchronous transaction callback.
 */
function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
	return (
		value !== null &&
		(typeof value === "object" || typeof value === "function") &&
		"then" in value &&
		typeof (value as { readonly then?: unknown }).then === "function"
	);
}
