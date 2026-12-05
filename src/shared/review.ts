/**
 * Participant role in a Review.
 * - `"reviewer"`: The participant (usually the human in the browser) who opens Threads and Submits Drafts.
 * - `"author"`: The participant (usually a coding agent via the CLI) who addresses Threads and modifies code.
 */
export type Role = "reviewer" | "author";

/**
 * Attachment kind of a Thread within a Review.
 * - `"line"`: Line Thread anchored to a line range in a specific file.
 * - `"workspace"`: Workspace Thread attached to the changes overall.
 */
export type ThreadKind = "line" | "workspace";

/**
 * Resolution status of a Thread.
 * - `"open"`: The Thread's conversation is still in progress.
 * - `"resolved"`: A participant has concluded the Thread.
 */
export type ThreadStatus = "open" | "resolved";

/**
 * Status transition requested for a Thread.
 * - `"resolve"`: Transition the Thread to `"resolved"`.
 * - `"reopen"`: Transition the Thread back to `"open"`.
 */
export type PendingStatusChange = "resolve" | "reopen";

/**
 * Visibility state of a Comment within a Review.
 * - `"draft"`: Written by the Reviewer and not yet Submitted; invisible to Authors.
 * - `"submitted"`: Visible to all participants (submitted by Reviewer or posted immediately by Author).
 */
export type CommentState = "draft" | "submitted";

/**
 * Reason why the Author's to-do list (`authorTodo`) contains no items.
 * - `"no-active-review"`: Either no Review has started or the latest Review has been completed.
 * - `"nothing-submitted"`: An active Review exists, but all Threads are still unsubmitted Drafts.
 * - `"all-resolved"`: Every submitted Thread in the active Review is currently `"resolved"`.
 * - `"all-waiting-on-reviewer"`: At least one submitted Thread is `"open"`, and every such Thread is waiting on the Reviewer.
 */
export type TodoEmptyReason =
	| "no-active-review"
	| "nothing-submitted"
	| "all-resolved"
	| "all-waiting-on-reviewer";
