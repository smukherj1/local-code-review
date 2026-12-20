import { z } from "zod";

/** Supported `comments.json` schema version. */
export const STORE_VERSION = 1;

/** Allowed values for which file version a Comment attaches to. */
export const COMMENT_SIDES = ["after", "before"] as const;

/** Allowed lifecycle Status values for a Comment. */
export const COMMENT_STATUSES = ["open", "resolved"] as const;

/**
 * Which version of a file a Comment attaches to:
 * - `"after"`: the working-tree (or staged index) version.
 * - `"before"`: the prior git revision shown on the left side of a diff.
 */
export type CommentSide = (typeof COMMENT_SIDES)[number];

/**
 * Lifecycle Status of a Comment:
 * - `"open"`: still needs attention from the Author or verification from the Reviewer.
 * - `"resolved"`: marked as addressed; stays collapsed until reopened or cleared.
 */
export type CommentStatus = (typeof COMMENT_STATUSES)[number];

/**
 * A single reviewer Comment stored in `<git-dir>/lcr/comments.json`.
 */
export type ReviewComment = {
	/** Unique positive integer assigned when the Comment is created. */
	readonly id: number;
	/** Repo-root-relative POSIX path using forward slashes and no leading slash. */
	readonly path: string;
	/** File Side to which the Comment attaches. */
	readonly side: CommentSide;
	/** Inclusive 1-based starting line number. */
	readonly startLine: number;
	/** Inclusive 1-based ending line number (`>= startLine`). */
	readonly endLine: number;
	/** Reviewer note body text. */
	readonly body: string;
	/** Current lifecycle Status. */
	readonly status: CommentStatus;
};

/**
 * On-disk structure of `<git-dir>/lcr/comments.json`.
 */
export type CommentStoreData = {
	/** Literal schema version (`1`). */
	readonly version: typeof STORE_VERSION;
	/** Next integer ID to assign (`>= 1` and strictly greater than all existing IDs). */
	readonly nextId: number;
	/** Ordered list of stored Comments. */
	readonly comments: readonly ReviewComment[];
};

/**
 * Payload required to create a new Comment in the store.
 */
export type AddCommentInput = {
	/** Repo-root-relative POSIX path. */
	readonly path: string;
	/** Target Side (`"after"` or `"before"`). */
	readonly side: CommentSide;
	/** Inclusive 1-based start line. */
	readonly startLine: number;
	/** Inclusive 1-based end line (`>= startLine`). */
	readonly endLine: number;
	/** Reviewer note body text. */
	readonly body: string;
};

/**
 * Structured error codes produced by the store module.
 */
export type StoreErrorCode =
	| "not-git-repo"
	| "invalid-store"
	| "unknown-comment-id"
	| "invalid-input"
	| "io-error";

/**
 * Structured error thrown by store operations with a machine-readable `code`.
 */
export class StoreError extends Error {
	/** Error category describing what failed. */
	readonly code: StoreErrorCode;

	/**
	 * Creates a `StoreError`.
	 *
	 * @param code - Structured error category.
	 * @param message - Human-readable description of what was attempted and failed.
	 * @param options - Optional underlying error cause.
	 */
	constructor(code: StoreErrorCode, message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "StoreError";
		this.code = code;
	}
}

/** Zod schema validating a repo-root-relative POSIX file path. */
const posixRelativePathSchema = z
	.string()
	.min(1, "path must not be empty")
	.refine((value) => !value.includes("\\"), {
		message: "path must use POSIX forward slashes",
	})
	.refine((value) => !value.startsWith("/"), {
		message: "path must be repo-root-relative (no leading slash)",
	})
	.refine((value) => !value.split("/").includes(".."), {
		message: "path must not contain '..' traversal segments",
	})
	.refine((value) => !value.split("/").includes(""), {
		message: "path must not contain empty segments or trailing slashes",
	});

/** Zod schema validating one stored `ReviewComment`. */
const reviewCommentSchema = z
	.object({
		id: z.number().int().positive(),
		path: posixRelativePathSchema,
		side: z.enum(COMMENT_SIDES),
		startLine: z.number().int().positive(),
		endLine: z.number().int().positive(),
		body: z.string(),
		status: z.enum(COMMENT_STATUSES),
	})
	.refine((comment) => comment.startLine <= comment.endLine, {
		message: "startLine must be less than or equal to endLine",
		path: ["endLine"],
	});

/** Zod schema validating a new `AddCommentInput`. */
const addCommentInputSchema = z
	.object({
		path: posixRelativePathSchema,
		side: z.enum(COMMENT_SIDES),
		startLine: z.number().int().positive(),
		endLine: z.number().int().positive(),
		body: z.string(),
	})
	.refine((input) => input.startLine <= input.endLine, {
		message: "startLine must be less than or equal to endLine",
		path: ["endLine"],
	});

/** Zod schema validating the full `comments.json` payload. */
const commentStoreSchema = z
	.object({
		version: z.literal(STORE_VERSION),
		nextId: z.number().int().positive(),
		comments: z.array(reviewCommentSchema),
	})
	.superRefine((data, ctx) => {
		const seenIds = new Set<number>();
		let maxId = 0;

		for (let index = 0; index < data.comments.length; index++) {
			const comment = data.comments[index];
			if (comment === undefined) {
				continue;
			}
			if (seenIds.has(comment.id)) {
				ctx.addIssue({
					code: "custom",
					path: ["comments", index, "id"],
					message: `duplicate comment id ${comment.id}`,
				});
			}
			seenIds.add(comment.id);
			if (comment.id > maxId) {
				maxId = comment.id;
			}
		}

		if (data.nextId <= maxId) {
			ctx.addIssue({
				code: "custom",
				path: ["nextId"],
				message: `nextId (${data.nextId}) must be strictly greater than max comment id (${maxId})`,
			});
		}
	});

/**
 * Returns a fresh empty store value (`{ version: 1, nextId: 1, comments: [] }`).
 *
 * @returns An empty valid `CommentStoreData` object.
 */
export function createEmptyStore(): CommentStoreData {
	return {
		version: STORE_VERSION,
		nextId: 1,
		comments: [],
	};
}

/**
 * Parses and validates raw JSON text read from `comments.json`.
 *
 * Rejects malformed JSON, unsupported schema versions, duplicate IDs, non-monotonic
 * `nextId`, invalid line ranges, and non-POSIX paths.
 *
 * @param raw - UTF-8 contents of `comments.json`.
 * @param filePath - Path of the file, included in error messages for context.
 * @returns Validated `CommentStoreData`.
 * @throws {StoreError} With code `"invalid-store"` when JSON parsing or schema validation fails.
 */
export function parseCommentStore(
	raw: string,
	filePath: string,
): CommentStoreData {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (error) {
		throw new StoreError(
			"invalid-store",
			`Failed to parse JSON in review store "${filePath}".`,
			{ cause: error },
		);
	}

	// Report unknown schema versions explicitly before running the full schema check.
	if (
		isRecord(parsed) &&
		"version" in parsed &&
		parsed.version !== STORE_VERSION
	) {
		throw new StoreError(
			"invalid-store",
			`Unsupported review store version ${String(parsed.version)} in "${filePath}" (expected ${STORE_VERSION}).`,
		);
	}

	const result = commentStoreSchema.safeParse(parsed);
	if (!result.success) {
		const details = result.error.issues
			.map((issue) => `${formatIssuePath(issue.path)}: ${issue.message}`)
			.join("; ");
		throw new StoreError(
			"invalid-store",
			`Invalid review store "${filePath}": ${details}`,
		);
	}

	return result.data;
}

/**
 * Validates an `AddCommentInput` before assigning an ID or writing to disk.
 *
 * @param input - New comment fields to validate.
 * @throws {StoreError} With code `"invalid-input"` when any field violates store invariants.
 */
export function validateAddCommentInput(input: AddCommentInput): void {
	const result = addCommentInputSchema.safeParse(input);
	if (!result.success) {
		const details = result.error.issues
			.map((issue) => `${formatIssuePath(issue.path)}: ${issue.message}`)
			.join("; ");
		throw new StoreError("invalid-input", `Invalid comment input: ${details}`);
	}
}

/**
 * Checks whether an unknown value is a non-null plain object record.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Formats a Zod issue path as dot notation for error diagnostics.
 */
function formatIssuePath(pathSegments: readonly PropertyKey[]): string {
	return pathSegments.length === 0
		? "store"
		: pathSegments.map(String).join(".");
}
