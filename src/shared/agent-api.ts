import { z } from "zod";
import {
	CommentDtoSchema,
	RoleSchema,
	SideSchema,
	ThreadStatusSchema,
} from "./ui-api.js";

/** HTTP request header carrying the Author's self-reported label (DESIGN §5.6). */
export const AGENT_LABEL_HEADER = "X-Lcr-Agent";

/** Default Author label used when `X-Lcr-Agent`, `--as`, and `LCR_AGENT` are omitted (PRD §5). */
export const DEFAULT_AGENT_LABEL = "agent";

/** Maximum length in characters allowed for an Author label (DESIGN §5.6). */
export const MAX_AGENT_LABEL_LENGTH = 64;

/**
 * Validates an Author label: 1–64 printable ASCII characters (`0x20`–`0x7E`),
 * not all whitespace (DESIGN §5.6).
 */
export const AgentLabelSchema = z
	.string()
	.min(1, "Agent label must not be empty.")
	.max(
		MAX_AGENT_LABEL_LENGTH,
		`Agent label must be at most ${MAX_AGENT_LABEL_LENGTH} characters.`,
	)
	.regex(
		/^[\x20-\x7E]+$/,
		"Agent label must contain only printable characters.",
	)
	.refine((value) => value.trim().length > 0, {
		message: "Agent label must not be blank.",
	});

/**
 * Reason why `GET agent/pending` returned no Threads (P2, R5).
 */
export const TodoEmptyReasonSchema = z.enum([
	"no-active-review",
	"nothing-submitted",
	"all-resolved",
	"all-waiting-on-reviewer",
]);

/**
 * Anchor of a Thread as exposed on `agent/*` endpoints:
 * - `"workspace"`: Workspace Thread attached to the overall change.
 * - `{ path, side, start, end }`: Line Thread anchored at its current relocated range.
 */
export const AuthorAnchorSchema = z.union([
	z.literal("workspace"),
	z.object({
		/** Current workspace-relative file path. */
		path: z.string().min(1),
		/** Diff side (`"base"` or `"work"`) where the Thread is anchored. */
		side: SideSchema,
		/** Current 1-based inclusive start line number. */
		start: z.number().int().min(1),
		/** Current 1-based inclusive end line number. */
		end: z.number().int().min(1),
	}),
]);

/** Author-facing Thread anchor; see `AuthorAnchorSchema`. */
export type AuthorAnchor = z.infer<typeof AuthorAnchorSchema>;

/**
 * Code excerpt attached to a Line Thread for Author endpoints (P2, T5):
 * - `{ before, lines, after }`: Current anchored lines plus surrounding context.
 * - `{ snapshot }`: Original anchored lines when the Thread is Outdated or unreadable.
 */
export const AuthorThreadCodeSchema = z.union([
	z.object({
		/** Up to `ANCHOR_CONTEXT_LINES` lines immediately preceding `lines`. */
		before: z.array(z.string()),
		/** Current anchored lines (`anchor.start..anchor.end`). */
		lines: z.array(z.string()),
		/** Up to `ANCHOR_CONTEXT_LINES` lines immediately following `lines`. */
		after: z.array(z.string()),
	}),
	z.object({
		/** Original anchored lines captured when the Thread was created. */
		snapshot: z.array(z.string()),
	}),
]);

/** Author-facing code excerpt; see `AuthorThreadCodeSchema`. */
export type AuthorThreadCode = z.infer<typeof AuthorThreadCodeSchema>;

/**
 * Thread representation returned by `GET agent/pending`, `GET agent/threads/:id`,
 * `POST agent/threads/:id/resolve`, and `POST agent/threads/:id/reopen` (P2).
 * Includes submitted Comments only; Reviewer Drafts are never exposed.
 */
export const AuthorThreadSchema = z.object({
	/** Workspace-wide numeric sequence identifier of the Thread. */
	id: z.number().int().min(1),
	/** `"workspace"` or the Line Thread's current `{ path, side, start, end }`. */
	anchor: AuthorAnchorSchema,
	/** Whether the Thread's anchor could not be found on the latest sync (T5). */
	outdated: z.boolean(),
	/** Current code with context, original snapshot when Outdated, or `null` for Workspace Threads. */
	code: AuthorThreadCodeSchema.nullable(),
	/** Current resolution status (`"open"` or `"resolved"`). */
	status: ThreadStatusSchema,
	/** Computed role currently expected to respond, or `null` (ST5). */
	waitingOn: RoleSchema.nullable(),
	/** Submitted Comments on this Thread in chronological order. */
	comments: z.array(CommentDtoSchema),
});

/** Author-facing Thread payload; see `AuthorThreadSchema`. */
export type AuthorThread = z.infer<typeof AuthorThreadSchema>;

/**
 * Response of `GET agent/pending`: either the Author's to-do Threads or the reason it is empty (P1, P2).
 */
export const AuthorPendingResponseSchema = z.discriminatedUnion("kind", [
	z.object({
		/** Indicates one or more Open Threads are waiting on the Author. */
		kind: z.literal("items"),
		/** Open Threads waiting on the Author, with current code and submitted Comments. */
		threads: z.array(AuthorThreadSchema),
	}),
	z.object({
		/** Indicates no Threads are waiting on the Author. */
		kind: z.literal("empty"),
		/** Reason why the Author's to-do list is empty. */
		reason: TodoEmptyReasonSchema,
	}),
]);

/** `GET agent/pending` response; see `AuthorPendingResponseSchema`. */
export type AuthorPendingResponse = z.infer<typeof AuthorPendingResponseSchema>;

/**
 * Request body for `POST agent/threads/:id/resolve` and `POST agent/threads/:id/reopen` (ST2, P4).
 */
export const AuthorStatusRequestSchema = z.object({
	/** Optional Markdown closing or reopening Comment posted alongside the status change. */
	body: z.string().min(1).optional(),
});

/** Request body for Author resolve/reopen; see `AuthorStatusRequestSchema`. */
export type AuthorStatusRequest = z.infer<typeof AuthorStatusRequestSchema>;

/**
 * Response of `POST agent/threads/:id/resolve` and `POST agent/threads/:id/reopen` (ST2).
 */
export const AuthorStatusResponseSchema = z.object({
	/** Resulting Thread state after the operation. */
	thread: AuthorThreadSchema,
	/** `true` if Thread status changed; `false` if it was already in the requested state. */
	changed: z.boolean(),
});

/** Response of Author resolve/reopen; see `AuthorStatusResponseSchema`. */
export type AuthorStatusResponse = z.infer<typeof AuthorStatusResponseSchema>;
