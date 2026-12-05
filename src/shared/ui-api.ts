import { z } from "zod";
import type {
	DiffResult,
	FileContent,
	FileReviewability,
	Hunk,
} from "./diff.js";

/**
 * Invalidation event published on the server EventBus and streamed over `GET ui/events` (DESIGN §5.2).
 * - `"disk-changed"`: Watcher detected a filesystem or git metadata change.
 * - `"review-changed"`: Active Review started, was discarded, or completed.
 * - `"thread-changed"`: A specific Thread (identified by `id`) was created, updated, or deleted.
 * - `"drafts-changed"`: Reviewer Draft state changed (created, edited, deleted, or submitted).
 */
export const UiEventSchema = z.discriminatedUnion("type", [
	z.object({
		/** Event kind indicating a disk or git metadata change. */
		type: z.literal("disk-changed"),
	}),
	z.object({
		/** Event kind indicating Review lifecycle state changed. */
		type: z.literal("review-changed"),
	}),
	z.object({
		/** Event kind indicating a specific Thread changed. */
		type: z.literal("thread-changed"),
		/** Numeric sequence identifier of the changed Thread. */
		id: z.number().int().min(1),
	}),
	z.object({
		/** Event kind indicating the Reviewer's unsubmitted Drafts changed. */
		type: z.literal("drafts-changed"),
	}),
]);

/** Live UI invalidation event; see `UiEventSchema`. */
export type UiEvent = z.infer<typeof UiEventSchema>;

/** Participant role schema (`"reviewer"` or `"author"`). */
export const RoleSchema = z.enum(["reviewer", "author"]);

/** Thread resolution status schema (`"open"` or `"resolved"`). */
export const ThreadStatusSchema = z.enum(["open", "resolved"]);

/** Pending status transition schema (`"resolve"` or `"reopen"`). */
export const PendingStatusChangeSchema = z.enum(["resolve", "reopen"]);

/** Comment visibility state schema (`"draft"` or `"submitted"`). */
export const CommentStateSchema = z.enum(["draft", "submitted"]);

/** Diff side schema (`"base"` or `"work"`). */
export const SideSchema = z.enum(["base", "work"]);

/** Summary of a Review returned by `GET ui/state`. */
export const ReviewSummarySchema = z.object({
	/** Internal ULID identifier of the Review. */
	id: z.string().min(1),
	/** Pinned Base commit or empty-tree SHA. */
	baseSha: z.string().min(1),
	/** Epoch millisecond timestamp when the Review started. */
	startedAt: z.number(),
	/** Epoch millisecond timestamp when completed, or `null` while active. */
	completedAt: z.number().nullable(),
});

/** Summary of a Review; see `ReviewSummarySchema`. */
export type ReviewSummary = z.infer<typeof ReviewSummarySchema>;

/** Serialized Comment returned on Reviewer endpoints. */
export const CommentDtoSchema = z.object({
	/** Internal ULID identifier of the Comment. */
	id: z.string().min(1),
	/** Numeric sequence identifier of the parent Thread. */
	threadId: z.number().int().min(1),
	/** Participant role that wrote the Comment. */
	role: RoleSchema,
	/** Self-reported participant label, or `null`. */
	label: z.string().nullable(),
	/** Markdown body of the Comment. */
	body: z.string(),
	/** Visibility state (`"draft"` or `"submitted"`). */
	state: CommentStateSchema,
	/** Owning Submission ULID for submitted Reviewer Comments, or `null`. */
	submissionId: z.string().nullable(),
	/** Epoch millisecond creation timestamp. */
	createdAt: z.number(),
	/** Epoch millisecond last-update timestamp. */
	updatedAt: z.number(),
});

/** Serialized Comment; see `CommentDtoSchema`. */
export type CommentDto = z.infer<typeof CommentDtoSchema>;

/** Common fields shared by Line and Workspace Threads returned on Reviewer endpoints. */
const ThreadCommonSchema = z.object({
	/** Workspace-wide numeric sequence identifier of the Thread. */
	id: z.number().int().min(1),
	/** Internal ULID of the owning Review. */
	reviewId: z.string().min(1),
	/** Current resolution status (`"open"` or `"resolved"`). */
	status: ThreadStatusSchema,
	/** Computed role currently expected to respond, or `null` (ST5). */
	waitingOn: RoleSchema.nullable(),
	/** Role of the participant who resolved this Thread, or `null`. */
	resolvedByRole: RoleSchema.nullable(),
	/** Label of the participant who resolved this Thread, or `null`. */
	resolvedByLabel: z.string().nullable(),
	/** Epoch millisecond timestamp when resolved, or `null`. */
	resolvedAt: z.number().nullable(),
	/** Epoch millisecond timestamp when last reopened, or `null`. */
	reopenedAt: z.number().nullable(),
	/** Reviewer's drafted status transition (`"resolve"` or `"reopen"`), or `null`. */
	pendingStatus: PendingStatusChangeSchema.nullable(),
	/** Ordered list of Comments on this Thread (including Reviewer Drafts). */
	comments: z.array(CommentDtoSchema),
});

/** Serialized Line or Workspace Thread returned on Reviewer endpoints. */
export const ThreadDtoSchema = z.discriminatedUnion("kind", [
	ThreadCommonSchema.extend({
		/** Discriminator for a Workspace Thread. */
		kind: z.literal("workspace"),
	}),
	ThreadCommonSchema.extend({
		/** Discriminator for a Line Thread. */
		kind: z.literal("line"),
		/** Original workspace-relative file path at Thread creation. */
		path: z.string().min(1),
		/** File path in the pinned Base at creation, or `null` for brand-new files. */
		basePath: z.string().min(1).nullable(),
		/** Diff side (`"base"` or `"work"`) where the anchor was created. */
		side: SideSchema,
		/** Original 1-based inclusive start line number. */
		start: z.number().int().min(1),
		/** Original 1-based inclusive end line number. */
		end: z.number().int().min(1),
		/** Exact anchored lines captured at creation without line terminators. */
		snapshot: z.array(z.string()),
		/** Surrounding context lines immediately preceding the anchor. */
		contextBefore: z.array(z.string()),
		/** Surrounding context lines immediately following the anchor. */
		contextAfter: z.array(z.string()),
		/** Latest relocated workspace-relative file path. */
		curPath: z.string().min(1),
		/** Latest relocated 1-based inclusive start line number. */
		curStart: z.number().int().min(1),
		/** Latest relocated 1-based inclusive end line number. */
		curEnd: z.number().int().min(1),
		/** Whether the anchor could not be located on the latest sync. */
		outdated: z.boolean(),
	}),
]);

/** Serialized Thread; see `ThreadDtoSchema`. */
export type ThreadDto = z.infer<typeof ThreadDtoSchema>;

/** Response of `GET ui/state`. */
export const ReviewerStateResponseSchema = z.object({
	/** Active Review summary, or `null` when no Review is active. */
	review: ReviewSummarySchema.nullable(),
	/** All Threads in the active Review with Comments (including Reviewer Drafts). */
	threads: z.array(ThreadDtoSchema),
	/** Count of Open Threads currently waiting on the Reviewer (U4). */
	waitingOnReviewer: z.number().int().min(0),
});

/** `GET ui/state` response; see `ReviewerStateResponseSchema`. */
export type ReviewerStateResponse = z.infer<typeof ReviewerStateResponseSchema>;

/** Relocated position of a Line Thread returned alongside `GET ui/diff`. */
export const ThreadPositionSchema = z.object({
	/** Current workspace-relative file path. */
	path: z.string().min(1),
	/** Current 1-based inclusive start line number. */
	start: z.number().int().min(1),
	/** Current 1-based inclusive end line number. */
	end: z.number().int().min(1),
	/** Whether the Thread's anchor is Outdated (T5). */
	outdated: z.boolean(),
});

/** Relocated Line Thread position; see `ThreadPositionSchema`. */
export type ThreadPosition = z.infer<typeof ThreadPositionSchema>;

/** Response of `GET ui/diff`. */
export type DiffResponse = {
	/** Base commit or empty-tree SHA used for this diff. */
	readonly base: string;
	/** Snapshot tree SHA representing the working tree at the moment of sync (empty when `untrackedOverflow` is `true`). */
	readonly snapshot: string;
	/** Diff outcome (`"ok"` with changed files, or `"base-missing"` if Base was pruned) (DS5). */
	readonly diff: DiffResult;
	/** Workspace-relative paths with unmerged index entries (merge/rebase conflicts) (D5). */
	readonly conflicts: readonly string[];
	/** `true` when untracked non-ignored files exceed `MAX_UNTRACKED` and sync stopped before staging (D4). */
	readonly untrackedOverflow: boolean;
	/** Relocated positions of all Line Threads keyed by stringified Thread id. */
	readonly positions: Readonly<Record<string, ThreadPosition>>;
};

/** Query parameters for `GET ui/diff/file` ("Load anyway" for a collapsed file). */
export const DiffFileQuerySchema = z.object({
	/** Snapshot tree SHA returned by `GET ui/diff`. */
	snapshot: z.string().min(1),
	/** Workspace-relative path of the collapsed file to load. */
	path: z.string().min(1),
});

/** `GET ui/diff/file` query parameters; see `DiffFileQuerySchema`. */
export type DiffFileQuery = z.infer<typeof DiffFileQuerySchema>;

/** Response of `GET ui/diff/file` returning hunks for one collapsed file from a snapshot (D4, D6). */
export type DiffFileResponse = {
	/** Workspace-relative path of the loaded file. */
	readonly path: string;
	/** Resolved reviewability (`"ok"` when text hunks loaded, or `"binary"` if invalid UTF-8). */
	readonly reviewable: FileReviewability;
	/** Parsed unified diff hunks for the file against Base. */
	readonly hunks: readonly Hunk[];
};

/** Query parameters for `GET ui/file`. */
export const FileQuerySchema = z.object({
	/** Snapshot tree SHA returned by `GET ui/diff`. */
	snapshot: z.string().min(1),
	/** Workspace-relative path of the file to read. */
	path: z.string().min(1),
	/** Diff side (`"base"` or `"work"`) to read from. */
	side: SideSchema,
	/** When `true` (`force=1`), bypasses `MAX_FILE_BYTES` and `MAX_FILE_LINES` limits (D4). */
	force: z.boolean().optional(),
});

/** `GET ui/file` query parameters; see `FileQuerySchema`. */
export type FileQuery = z.infer<typeof FileQuerySchema>;

/** Response of `GET ui/file` (reuses `FileContent`). */
export type FileContentResponse = FileContent;

/** Query parameters for `GET ui/tree`. */
export const TreeQuerySchema = z.object({
	/** Snapshot tree SHA returned by `GET ui/diff`. */
	snapshot: z.string().min(1),
});

/** `GET ui/tree` query parameters; see `TreeQuerySchema`. */
export type TreeQuery = z.infer<typeof TreeQuerySchema>;

/** Response of `GET ui/tree` listing every file in the frozen snapshot tree (U1, U2). */
export const TreeResponseSchema = z.object({
	/** Snapshot tree SHA whose file list is returned. */
	snapshot: z.string().min(1),
	/** Sorted workspace-relative paths of all tracked and untracked non-ignored files in `snapshot`. */
	files: z.array(z.string()),
});

/** `GET ui/tree` response; see `TreeResponseSchema`. */
export type TreeResponse = z.infer<typeof TreeResponseSchema>;

/** Request body for `POST ui/threads`. */
export const CreateThreadRequestSchema = z
	.discriminatedUnion("kind", [
		z.object({
			/** Creates a Workspace Thread attached to the overall change. */
			kind: z.literal("workspace"),
			/** Optional Base SHA to pin if this Thread starts the Review. */
			base: z.string().min(1).optional(),
			/** Markdown body of the opening Draft Comment. */
			body: z.string().min(1),
		}),
		z.object({
			/** Creates a Line Thread anchored to a line range in a file. */
			kind: z.literal("line"),
			/** Base SHA of the loaded diff; pinned if this Thread starts the Review. */
			base: z.string().min(1),
			/** Workspace-relative file path shown in the loaded diff. */
			path: z.string().min(1),
			/** Optional path of the file in Base (from rename map), or `null` if brand-new. */
			basePath: z.string().min(1).nullable().optional(),
			/** Diff side (`"base"` or `"work"`) where the Reviewer clicked. */
			side: SideSchema,
			/** Original 1-based inclusive start line number. */
			start: z.number().int().min(1),
			/** Original 1-based inclusive end line number (must be `>= start`). */
			end: z.number().int().min(1),
			/** Exact anchored lines captured from the loaded diff. */
			snapshot: z.array(z.string()).min(1),
			/** Up to `ANCHOR_CONTEXT_LINES` lines immediately preceding the anchor. */
			contextBefore: z.array(z.string()),
			/** Up to `ANCHOR_CONTEXT_LINES` lines immediately following the anchor. */
			contextAfter: z.array(z.string()),
			/** Markdown body of the opening Draft Comment. */
			body: z.string().min(1),
		}),
	])
	.superRefine((value, ctx) => {
		if (value.kind === "line" && value.end < value.start) {
			ctx.addIssue({
				code: "custom",
				path: ["end"],
				message: "end line must be greater than or equal to start line.",
			});
		}
	});

/** `POST ui/threads` request body; see `CreateThreadRequestSchema`. */
export type CreateThreadRequest = z.infer<typeof CreateThreadRequestSchema>;

/** Request body for `POST ui/threads/:id/comments`. */
export const AddCommentRequestSchema = z.object({
	/** Markdown body of the Draft reply Comment. */
	body: z.string().min(1),
});

/** `POST ui/threads/:id/comments` request body; see `AddCommentRequestSchema`. */
export type AddCommentRequest = z.infer<typeof AddCommentRequestSchema>;

/** Request body for `PATCH ui/comments/:id`. */
export const EditCommentRequestSchema = z.object({
	/** Replacement Markdown body for the Draft Comment. */
	body: z.string().min(1),
});

/** `PATCH ui/comments/:id` request body; see `EditCommentRequestSchema`. */
export type EditCommentRequest = z.infer<typeof EditCommentRequestSchema>;

/** Response of `DELETE ui/comments/:id`. */
export const DeleteCommentResponseSchema = z.object({
	/** Resulting deletion scope decided by the lifecycle rules (R2). */
	action: z.enum(["delete-comment", "delete-thread", "discard-review"]),
	/** Numeric identifier of the Thread that owned the deleted Comment. */
	threadId: z.number().int().min(1),
});

/** `DELETE ui/comments/:id` response; see `DeleteCommentResponseSchema`. */
export type DeleteCommentResponse = z.infer<typeof DeleteCommentResponseSchema>;

/** Response of `POST ui/submit`. */
export const SubmitResponseSchema = z.object({
	/** Internal ULID of the committed Submission batch. */
	submissionId: z.string().min(1),
	/** Number of Draft Comments transitioned to `"submitted"`. */
	submitted: z.number().int().min(0),
	/** Counts of pending status changes applied vs skipped because the target state already held. */
	statusChanges: z.object({
		/** Pending status changes that changed Thread status on Submit. */
		applied: z.number().int().min(0),
		/** Pending status changes skipped because the target state already held. */
		skipped: z.number().int().min(0),
	}),
});

/** `POST ui/submit` response; see `SubmitResponseSchema`. */
export type SubmitResponse = z.infer<typeof SubmitResponseSchema>;

/** Request body for `PUT ui/threads/:id/pending-status`. */
export const SetPendingStatusRequestSchema = z.object({
	/** Drafted status transition (`"resolve"` or `"reopen"`) to apply on Submit (ST2). */
	change: PendingStatusChangeSchema,
});

/** `PUT ui/threads/:id/pending-status` request body; see `SetPendingStatusRequestSchema`. */
export type SetPendingStatusRequest = z.infer<
	typeof SetPendingStatusRequestSchema
>;

/** Request body for `POST ui/review/complete`. */
export const CompleteReviewRequestSchema = z.object({
	/**
	 * Must be `true` to complete a Review that still has Open Threads; when `false` and Open
	 * Threads remain, the server responds with `409 open-threads` (R3).
	 */
	confirm: z.boolean(),
});

/** `POST ui/review/complete` request body; see `CompleteReviewRequestSchema`. */
export type CompleteReviewRequest = z.infer<typeof CompleteReviewRequestSchema>;

/** Response of `POST ui/review/complete`. */
export const CompleteReviewResponseSchema = z.object({
	/** Internal ULID of the Completed Review. */
	reviewId: z.string().min(1),
	/** Epoch millisecond timestamp recorded as `completedAt`. */
	completedAt: z.number(),
});

/** `POST ui/review/complete` response; see `CompleteReviewResponseSchema`. */
export type CompleteReviewResponse = z.infer<
	typeof CompleteReviewResponseSchema
>;
