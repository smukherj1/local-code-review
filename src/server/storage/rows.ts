import type { SQLOutputValue } from "node:sqlite";
import type {
	CommentState,
	PendingStatusChange,
	Role,
	Side,
	ThreadKind,
	ThreadStatus,
} from "../../shared/index.js";
import {
	type CommentRecord,
	type LineThreadRecord,
	type ReviewRecord,
	StoreError,
	type SubmissionRecord,
	type ThreadRecord,
} from "./types.js";

/** Valid `Role` values accepted from SQLite rows. */
const ROLES: readonly Role[] = ["reviewer", "author"];

/** Valid `ThreadKind` values accepted from SQLite rows. */
const THREAD_KINDS: readonly ThreadKind[] = ["line", "workspace"];

/** Valid `Side` values accepted from SQLite rows. */
const SIDES: readonly Side[] = ["base", "work"];

/** Valid `ThreadStatus` values accepted from SQLite rows. */
const THREAD_STATUSES: readonly ThreadStatus[] = ["open", "resolved"];

/** Valid `PendingStatusChange` values accepted from SQLite rows. */
const PENDING_CHANGES: readonly PendingStatusChange[] = ["resolve", "reopen"];

/** Valid `CommentState` values accepted from SQLite rows. */
const COMMENT_STATES: readonly CommentState[] = ["draft", "submitted"];

/**
 * Raw column-value map returned by `StatementSync.get()` or `.all()`.
 */
export type SqlRow = Record<string, SQLOutputValue>;

/**
 * Maps a raw `reviews` SQLite row to a validated plain `ReviewRecord`.
 *
 * @param row - Raw SQLite row from the `reviews` table.
 * @returns Plain `ReviewRecord` object.
 * @throws {StoreError} With `"corrupt-data"` if any column has an unexpected type.
 */
export function mapReviewRow(row: SqlRow): ReviewRecord {
	return {
		id: expectString(row, "reviews", "id"),
		baseSha: expectString(row, "reviews", "base_sha"),
		startedAt: expectInt(row, "reviews", "started_at"),
		completedAt: expectNullableInt(row, "reviews", "completed_at"),
	};
}

/**
 * Maps a raw `threads` SQLite row to a validated plain `ThreadRecord`.
 *
 * @param row - Raw SQLite row from the `threads` table.
 * @returns Plain `LineThreadRecord` or `WorkspaceThreadRecord`.
 * @throws {StoreError} With `"corrupt-data"` if any column or JSON anchor field is invalid.
 */
export function mapThreadRow(row: SqlRow): ThreadRecord {
	const kind = expectEnum(row, "threads", "kind", THREAD_KINDS);
	const common = {
		id: expectInt(row, "threads", "id"),
		reviewId: expectString(row, "threads", "review_id"),
		status: expectEnum(row, "threads", "status", THREAD_STATUSES),
		resolvedByRole: expectNullableEnum(
			row,
			"threads",
			"resolved_by_role",
			ROLES,
		),
		resolvedByLabel: expectNullableString(row, "threads", "resolved_by_label"),
		resolvedAt: expectNullableInt(row, "threads", "resolved_at"),
		reopenedAt: expectNullableInt(row, "threads", "reopened_at"),
		pendingStatus: expectNullableEnum(
			row,
			"threads",
			"pending_status",
			PENDING_CHANGES,
		),
	};

	if (kind === "workspace") {
		return {
			...common,
			kind: "workspace",
		};
	}

	return mapLineThreadRow(row, common);
}

/**
 * Maps a raw `comments` SQLite row to a validated plain `CommentRecord`.
 *
 * @param row - Raw SQLite row from the `comments` table.
 * @returns Plain `CommentRecord` object.
 * @throws {StoreError} With `"corrupt-data"` if any column has an unexpected type or enum value.
 */
export function mapCommentRow(row: SqlRow): CommentRecord {
	return {
		id: expectString(row, "comments", "id"),
		threadId: expectInt(row, "comments", "thread_id"),
		role: expectEnum(row, "comments", "role", ROLES),
		label: expectNullableString(row, "comments", "label"),
		body: expectString(row, "comments", "body"),
		state: expectEnum(row, "comments", "state", COMMENT_STATES),
		submissionId: expectNullableString(row, "comments", "submission_id"),
		createdAt: expectInt(row, "comments", "created_at"),
		updatedAt: expectInt(row, "comments", "updated_at"),
	};
}

/**
 * Maps a raw `submissions` SQLite row to a validated plain `SubmissionRecord`.
 *
 * @param row - Raw SQLite row from the `submissions` table.
 * @returns Plain `SubmissionRecord` object.
 * @throws {StoreError} With `"corrupt-data"` if any column has an unexpected type.
 */
export function mapSubmissionRow(row: SqlRow): SubmissionRecord {
	return {
		id: expectString(row, "submissions", "id"),
		reviewId: expectString(row, "submissions", "review_id"),
		submittedAt: expectInt(row, "submissions", "submitted_at"),
	};
}

/**
 * Shared Thread metadata fields extracted before branching on `kind`.
 */
type CommonThreadFields = {
	readonly id: number;
	readonly reviewId: string;
	readonly status: ThreadStatus;
	readonly resolvedByRole: Role | null;
	readonly resolvedByLabel: string | null;
	readonly resolvedAt: number | null;
	readonly reopenedAt: number | null;
	readonly pendingStatus: PendingStatusChange | null;
};

/**
 * Decodes Line Thread anchor and relocated position columns from a `threads` row.
 */
function mapLineThreadRow(
	row: SqlRow,
	common: CommonThreadFields,
): LineThreadRecord {
	return {
		...common,
		kind: "line",
		path: expectString(row, "threads", "path"),
		basePath: expectNullableString(row, "threads", "base_path"),
		side: expectEnum(row, "threads", "side", SIDES),
		start: expectInt(row, "threads", "start"),
		end: expectInt(row, "threads", "end"),
		snapshot: expectStringArrayJson(row, "threads", "snapshot"),
		contextBefore: expectStringArrayJson(row, "threads", "context_before"),
		contextAfter: expectStringArrayJson(row, "threads", "context_after"),
		curPath: expectString(row, "threads", "cur_path"),
		curStart: expectInt(row, "threads", "cur_start"),
		curEnd: expectInt(row, "threads", "cur_end"),
		outdated: expectBooleanInt(row, "threads", "outdated"),
	};
}

/**
 * Reads a required non-null string column from `row`.
 */
function expectString(row: SqlRow, table: string, column: string): string {
	const value = row[column];
	if (typeof value !== "string") {
		throw new StoreError(
			"corrupt-data",
			`Corrupt value in ${table}.${column}: expected string, got ${typeof value}.`,
		);
	}
	return value;
}

/**
 * Reads a nullable string column from `row`.
 */
function expectNullableString(
	row: SqlRow,
	table: string,
	column: string,
): string | null {
	const value = row[column];
	if (value === null) {
		return null;
	}
	if (typeof value !== "string") {
		throw new StoreError(
			"corrupt-data",
			`Corrupt value in ${table}.${column}: expected string or null, got ${typeof value}.`,
		);
	}
	return value;
}

/**
 * Reads a required finite integer column from `row`.
 */
function expectInt(row: SqlRow, table: string, column: string): number {
	const value = row[column];
	if (typeof value !== "number" || !Number.isInteger(value)) {
		throw new StoreError(
			"corrupt-data",
			`Corrupt value in ${table}.${column}: expected integer, got ${String(value)}.`,
		);
	}
	return value;
}

/**
 * Reads a nullable finite integer column from `row`.
 */
function expectNullableInt(
	row: SqlRow,
	table: string,
	column: string,
): number | null {
	const value = row[column];
	if (value === null) {
		return null;
	}
	if (typeof value !== "number" || !Number.isInteger(value)) {
		throw new StoreError(
			"corrupt-data",
			`Corrupt value in ${table}.${column}: expected integer or null, got ${String(value)}.`,
		);
	}
	return value;
}

/**
 * Reads a SQLite boolean integer (`0` or `1`) from `row`.
 */
function expectBooleanInt(row: SqlRow, table: string, column: string): boolean {
	const value = row[column];
	if (value !== 0 && value !== 1) {
		throw new StoreError(
			"corrupt-data",
			`Corrupt value in ${table}.${column}: expected 0 or 1, got ${String(value)}.`,
		);
	}
	return value === 1;
}

/**
 * Reads a required closed-enum string column from `row`.
 */
function expectEnum<T extends string>(
	row: SqlRow,
	table: string,
	column: string,
	allowed: readonly T[],
): T {
	const value = expectString(row, table, column);
	if (!allowed.includes(value as T)) {
		throw new StoreError(
			"corrupt-data",
			`Corrupt value in ${table}.${column}: unexpected enum value "${value}".`,
		);
	}
	return value as T;
}

/**
 * Reads a nullable closed-enum string column from `row`.
 */
function expectNullableEnum<T extends string>(
	row: SqlRow,
	table: string,
	column: string,
	allowed: readonly T[],
): T | null {
	const value = expectNullableString(row, table, column);
	if (value === null) {
		return null;
	}
	if (!allowed.includes(value as T)) {
		throw new StoreError(
			"corrupt-data",
			`Corrupt value in ${table}.${column}: unexpected enum value "${value}".`,
		);
	}
	return value as T;
}

/**
 * Parses a JSON-encoded array of strings stored in a `TEXT` column.
 */
function expectStringArrayJson(
	row: SqlRow,
	table: string,
	column: string,
): readonly string[] {
	const raw = expectString(row, table, column);
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (error) {
		throw new StoreError(
			"corrupt-data",
			`Corrupt JSON in ${table}.${column}: failed to parse string array.`,
			{ cause: error },
		);
	}

	if (
		!Array.isArray(parsed) ||
		!parsed.every((item) => typeof item === "string")
	) {
		throw new StoreError(
			"corrupt-data",
			`Corrupt JSON in ${table}.${column}: expected an array of strings.`,
		);
	}

	return parsed;
}
