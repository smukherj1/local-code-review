import type { DatabaseSync } from "node:sqlite";
import { StoreError } from "./types.js";

/**
 * Latest SQLite schema version understood by this build of lcr.
 */
export const LATEST_SCHEMA_VERSION = 1;

/**
 * Ordered list of handwritten SQL schema migrations keyed by target `PRAGMA user_version`.
 */
const MIGRATIONS: readonly Migration[] = [
	{
		version: 1,
		sql: `
-- Monotonic Workspace-wide integer sequences; thread_id is never reused across Reviews.
CREATE TABLE sequences (
	-- Logical sequence identifier (e.g. 'thread_id').
	name TEXT PRIMARY KEY,
	-- Next integer identifier to allocate on increment (always >= 1).
	next_value INTEGER NOT NULL CHECK (next_value >= 1)
) STRICT;

INSERT INTO sequences (name, next_value) VALUES ('thread_id', 1);

-- Reviews table holding the single active Review (completed_at IS NULL) and all Completed Reviews (R1, R4).
CREATE TABLE reviews (
	-- Internal ULID identifying the Review.
	id TEXT PRIMARY KEY,
	-- Pinned Base commit SHA (or empty-tree SHA for repos with no commits).
	base_sha TEXT NOT NULL,
	-- Epoch millisecond timestamp when the Review started.
	started_at INTEGER NOT NULL,
	-- Epoch millisecond timestamp when completed, or NULL while active.
	completed_at INTEGER
) STRICT;

-- Enforce at most one active Review per Workspace (R1).
CREATE UNIQUE INDEX idx_reviews_one_active ON reviews (1) WHERE completed_at IS NULL;

-- Submissions table recording each atomic batch sent by the Reviewer (S3).
CREATE TABLE submissions (
	-- Internal ULID identifying the Submission.
	id TEXT PRIMARY KEY,
	-- Parent Review ULID.
	review_id TEXT NOT NULL REFERENCES reviews (id) ON DELETE CASCADE,
	-- Epoch millisecond timestamp when the Submission was committed.
	submitted_at INTEGER NOT NULL
) STRICT;

CREATE INDEX idx_submissions_review_id ON submissions (review_id, submitted_at);

-- Threads table storing Line Threads and Workspace Threads, their original anchors,
-- latest relocated positions, status, resolver metadata, and Reviewer pending status (T1-T5, ST1-ST4).
CREATE TABLE threads (
	-- Workspace-wide sequential integer id shown as #id.
	id INTEGER PRIMARY KEY CHECK (id >= 1),
	-- Parent Review ULID.
	review_id TEXT NOT NULL REFERENCES reviews (id) ON DELETE CASCADE,
	-- Thread kind: 'line' (file + line range) or 'workspace' (overall change).
	kind TEXT NOT NULL CHECK (kind IN ('line', 'workspace')),
	-- Original workspace-relative file path at Thread creation (NULL for Workspace Threads).
	path TEXT,
	-- File path in the pinned Base at creation, or NULL for brand-new files and Workspace Threads.
	base_path TEXT,
	-- Original diff side ('base' or 'work', NULL for Workspace Threads).
	side TEXT CHECK (side IS NULL OR side IN ('base', 'work')),
	-- Original 1-based inclusive start line number (NULL for Workspace Threads).
	start INTEGER,
	-- Original 1-based inclusive end line number (NULL for Workspace Threads).
	"end" INTEGER,
	-- JSON array of exact anchored lines captured at creation (NULL for Workspace Threads).
	snapshot TEXT,
	-- JSON array of up to ANCHOR_CONTEXT_LINES preceding lines (NULL for Workspace Threads).
	context_before TEXT,
	-- JSON array of up to ANCHOR_CONTEXT_LINES following lines (NULL for Workspace Threads).
	context_after TEXT,
	-- Latest relocated workspace-relative file path (NULL for Workspace Threads).
	cur_path TEXT,
	-- Latest relocated 1-based inclusive start line number (NULL for Workspace Threads).
	cur_start INTEGER,
	-- Latest relocated 1-based inclusive end line number (NULL for Workspace Threads).
	cur_end INTEGER,
	-- 1 when anchor relocation could not locate the snapshot or Base was pruned; 0 otherwise.
	outdated INTEGER NOT NULL DEFAULT 0 CHECK (outdated IN (0, 1)),
	-- Current resolution status ('open' or 'resolved').
	status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
	-- Role ('reviewer' or 'author') that resolved this Thread, or NULL when Open.
	resolved_by_role TEXT CHECK (resolved_by_role IS NULL OR resolved_by_role IN ('reviewer', 'author')),
	-- Self-reported label of the participant that resolved this Thread, or NULL.
	resolved_by_label TEXT,
	-- Epoch millisecond timestamp when resolved, or NULL when Open.
	resolved_at INTEGER,
	-- Epoch millisecond timestamp when last reopened, or NULL if never reopened.
	reopened_at INTEGER,
	-- Reviewer's drafted status change ('resolve' or 'reopen') applied on Submit, or NULL.
	pending_status TEXT CHECK (pending_status IS NULL OR pending_status IN ('resolve', 'reopen')),
	CHECK (
		(
			kind = 'workspace'
			AND path IS NULL
			AND base_path IS NULL
			AND side IS NULL
			AND start IS NULL
			AND "end" IS NULL
			AND snapshot IS NULL
			AND context_before IS NULL
			AND context_after IS NULL
			AND cur_path IS NULL
			AND cur_start IS NULL
			AND cur_end IS NULL
			AND outdated = 0
		)
		OR (
			kind = 'line'
			AND path IS NOT NULL
			AND side IS NOT NULL
			AND start IS NOT NULL
			AND "end" IS NOT NULL
			AND snapshot IS NOT NULL
			AND context_before IS NOT NULL
			AND context_after IS NOT NULL
			AND cur_path IS NOT NULL
			AND cur_start IS NOT NULL
			AND cur_end IS NOT NULL
			AND start >= 1
			AND "end" >= start
			AND cur_start >= 1
			AND cur_end >= cur_start
		)
	),
	CHECK (
		(
			status = 'open'
			AND resolved_by_role IS NULL
			AND resolved_by_label IS NULL
			AND resolved_at IS NULL
		)
		OR (
			status = 'resolved'
			AND resolved_by_role IS NOT NULL
			AND resolved_at IS NOT NULL
		)
	)
) STRICT;

CREATE INDEX idx_threads_review_id ON threads (review_id, id);

-- Comments table storing Reviewer Drafts, submitted Reviewer Comments, and immediate Author Comments (S1-S4).
CREATE TABLE comments (
	-- Internal ULID identifying the Comment.
	id TEXT PRIMARY KEY,
	-- Numeric sequence identifier of the parent Thread.
	thread_id INTEGER NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
	-- Authoring participant role ('reviewer' or 'author').
	role TEXT NOT NULL CHECK (role IN ('reviewer', 'author')),
	-- Self-reported participant label (for example from X-Lcr-Agent), or NULL.
	label TEXT,
	-- Markdown body of the Comment.
	body TEXT NOT NULL,
	-- Visibility state ('draft' or 'submitted').
	state TEXT NOT NULL CHECK (state IN ('draft', 'submitted')),
	-- Owning Submission ULID for submitted Reviewer Comments; NULL for Drafts and Author Comments.
	submission_id TEXT REFERENCES submissions (id) ON DELETE CASCADE,
	-- Epoch millisecond timestamp when the Comment was created.
	created_at INTEGER NOT NULL,
	-- Epoch millisecond timestamp when the Comment was last updated.
	updated_at INTEGER NOT NULL,
	CHECK (
		(role = 'author' AND state = 'submitted' AND submission_id IS NULL)
		OR (role = 'reviewer' AND state = 'draft' AND submission_id IS NULL)
		OR (role = 'reviewer' AND state = 'submitted' AND submission_id IS NOT NULL)
	)
) STRICT;

CREATE INDEX idx_comments_thread_id ON comments (thread_id, created_at);
CREATE INDEX idx_comments_submission_id ON comments (submission_id) WHERE submission_id IS NOT NULL;
`,
	},
];

/**
 * Inspects `PRAGMA user_version` and applies any pending schema migrations in one transaction.
 *
 * Precondition: `db` is an open SQLite connection to `dbPath` with no transaction active.
 * Side effects: Creates tables/indexes and advances `PRAGMA user_version` to `LATEST_SCHEMA_VERSION`
 * when the database is behind; performs no writes when already at `LATEST_SCHEMA_VERSION`.
 *
 * @param db - Open `DatabaseSync` instance.
 * @param dbPath - Filesystem path to the database file, used for error messages.
 * @throws {StoreError} With `"db-too-new"` if `user_version > LATEST_SCHEMA_VERSION`,
 *   or `"migration-failed"` if reading `user_version` or executing migrations fails.
 */
export function applyMigrations(db: DatabaseSync, dbPath: string): void {
	const currentVersion = readSchemaVersion(db, dbPath);

	if (currentVersion > LATEST_SCHEMA_VERSION) {
		throw new StoreError(
			"db-too-new",
			`Database at "${dbPath}" has schema version ${currentVersion}, which is newer than supported version ${LATEST_SCHEMA_VERSION}; please upgrade lcr.`,
		);
	}

	if (currentVersion === LATEST_SCHEMA_VERSION) {
		return;
	}

	const pending = MIGRATIONS.filter(
		(migration) => migration.version > currentVersion,
	);

	try {
		db.exec("BEGIN IMMEDIATE;");
		for (const migration of pending) {
			db.exec(migration.sql);
		}
		db.exec(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION};`);
		db.exec("COMMIT;");
	} catch (error) {
		if (db.isTransaction) {
			try {
				db.exec("ROLLBACK;");
			} catch {
				// Preserve the primary migration failure when rollback also errors.
			}
		}
		throw new StoreError(
			"migration-failed",
			`Failed to migrate SQLite database at "${dbPath}" from version ${currentVersion} to ${LATEST_SCHEMA_VERSION}.`,
			{ cause: error },
		);
	}
}

/**
 * Definition of a single numbered schema migration.
 */
type Migration = {
	/** Target `PRAGMA user_version` established by this migration. */
	readonly version: number;
	/** DDL statements executed to advance to `version`. */
	readonly sql: string;
};

/**
 * Reads and validates the integer `PRAGMA user_version` from `db`.
 */
function readSchemaVersion(db: DatabaseSync, dbPath: string): number {
	let row: { user_version?: unknown } | undefined;
	try {
		row = db.prepare("PRAGMA user_version").get() as
			| { user_version?: unknown }
			| undefined;
	} catch (error) {
		throw new StoreError(
			"migration-failed",
			`Failed to read PRAGMA user_version from "${dbPath}".`,
			{ cause: error },
		);
	}

	const version = row?.user_version;
	if (
		typeof version !== "number" ||
		!Number.isInteger(version) ||
		version < 0
	) {
		throw new StoreError(
			"migration-failed",
			`Unexpected PRAGMA user_version value in "${dbPath}": ${String(version)}.`,
		);
	}

	return version;
}
