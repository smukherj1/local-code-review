import { type FormEvent, useState } from "react";
import type {
	CommentDto,
	PendingStatusChange,
	ThreadDto,
} from "../../shared/index.js";
import { Markdown } from "./Markdown.js";
import styles from "./ThreadCard.module.css";

/** Default no-op callback used when optional status handlers are omitted. */
const NOOP = (): void => undefined;

/** Props for `<ThreadCard>`. */
export type ThreadCardProps = {
	/** Thread (with ordered Comments including Reviewer Drafts) to display. */
	readonly thread: ThreadDto;
	/** Optional display range override (e.g. original range until next Reload). */
	readonly rangeLabel?: string;
	/**
	 * Optional Outdated override from the loaded diff's `positions` map (DESIGN §7).
	 * Defaults to `thread.outdated` for Line Threads when omitted.
	 */
	readonly outdated?: boolean;
	/** Adds a new Reviewer Draft reply Comment to this Thread. */
	readonly onReply: (threadId: number, body: string) => void | Promise<void>;
	/** Saves an edited body for an existing Reviewer Draft Comment. */
	readonly onEditComment: (
		commentId: string,
		body: string,
	) => void | Promise<void>;
	/** Deletes an existing Reviewer Draft Comment. */
	readonly onDeleteComment: (commentId: string) => void | Promise<void>;
	/** Drafts a pending `"resolve"` or `"reopen"` status change on this Thread (ST2). */
	readonly onSetPendingStatus?: (
		threadId: number,
		change: PendingStatusChange,
	) => void | Promise<void>;
	/** Undoes a drafted pending status change on this Thread (ST2). */
	readonly onClearPendingStatus?: (threadId: number) => void | Promise<void>;
	/** Disables mutation buttons while a request is in flight. */
	readonly isBusy?: boolean;
};

/**
 * Displays a single Thread with its Comments, resolution metadata (ST4), pending status
 * Drafts with Undo (ST2, ST5), Outdated badge and original snapshot (T5), Draft edit/delete
 * controls, and a reply composer with Comment / Resolve / Reopen actions.
 *
 * @param props - Thread data and mutation callbacks.
 */
export function ThreadCard({
	thread,
	rangeLabel,
	outdated,
	onReply,
	onEditComment,
	onDeleteComment,
	onSetPendingStatus = NOOP,
	onClearPendingStatus = NOOP,
	isBusy = false,
}: ThreadCardProps) {
	const [replyBody, setReplyBody] = useState("");
	const [editingId, setEditingId] = useState<string | null>(null);
	const [editBody, setEditBody] = useState("");

	const isOutdated = outdated ?? (thread.kind === "line" && thread.outdated);
	const isSubmitted = thread.comments.some(
		(comment) => comment.state === "submitted",
	);
	const hasReviewerDraftComment = thread.comments.some(
		(comment) => comment.state === "draft" && comment.role === "reviewer",
	);
	const trimmedReply = replyBody.trim();
	const hasReplyText = trimmedReply.length > 0;
	const showReopenHint =
		thread.pendingStatus === "reopen" && !hasReviewerDraftComment;
	const statusAction: PendingStatusChange =
		thread.status === "open" ? "resolve" : "reopen";

	const startEditing = (comment: CommentDto): void => {
		setEditingId(comment.id);
		setEditBody(comment.body);
	};

	const cancelEditing = (): void => {
		setEditingId(null);
		setEditBody("");
	};

	const handleSaveEdit = async (
		event: FormEvent<HTMLFormElement>,
		commentId: string,
	): Promise<void> => {
		event.preventDefault();
		const trimmed = editBody.trim();
		if (trimmed.length === 0 || isBusy) {
			return;
		}
		await onEditComment(commentId, trimmed);
		setEditingId(null);
		setEditBody("");
	};

	const handleReplySubmit = async (
		event: FormEvent<HTMLFormElement>,
	): Promise<void> => {
		event.preventDefault();
		if (!hasReplyText || isBusy) {
			return;
		}
		await onReply(thread.id, trimmedReply);
		setReplyBody("");
	};

	const handleCommentAndChangeStatus = async (): Promise<void> => {
		if (!hasReplyText || isBusy) {
			return;
		}
		await onReply(thread.id, trimmedReply);
		await onSetPendingStatus(thread.id, statusAction);
		setReplyBody("");
	};

	return (
		<article
			className={styles.card}
			data-testid={`thread-card-${thread.id}`}
			data-thread-id={thread.id}
		>
			<header className={styles.header}>
				<span className={styles.threadId}>#{thread.id}</span>
				{rangeLabel !== undefined && (
					<span className={styles.rangeLabel}>{rangeLabel}</span>
				)}
				{isOutdated && (
					<span className={styles.outdatedBadge} data-testid="outdated-badge">
						Outdated
					</span>
				)}
				<span className={styles.statusBadge}>{thread.status}</span>
				{thread.waitingOn !== null && (
					<span className={styles.waitingBadge}>
						Waiting on {thread.waitingOn}
					</span>
				)}
			</header>

			{thread.status === "resolved" && (
				<div className={styles.resolvedMeta} data-testid="resolved-meta">
					<span>Resolved by {formatResolver(thread)}</span>
					{thread.resolvedAt !== null && (
						<>
							{" at "}
							<time dateTime={new Date(thread.resolvedAt).toISOString()}>
								{new Date(thread.resolvedAt).toLocaleString()}
							</time>
						</>
					)}
				</div>
			)}

			{thread.pendingStatus !== null && (
				<div
					className={styles.pendingStatusBar}
					data-testid="pending-status-bar"
				>
					<div className={styles.pendingStatusRow}>
						<span className={styles.pendingStatusLabel}>
							{thread.pendingStatus === "resolve"
								? "Will resolve on Submit"
								: "Will reopen on Submit"}
						</span>
						<button
							type="button"
							className={styles.linkButton}
							onClick={() => void onClearPendingStatus(thread.id)}
							disabled={isBusy}
						>
							Undo
						</button>
					</div>
					{showReopenHint && (
						<div
							className={styles.reopenHint}
							data-testid="reopen-no-comment-hint"
						>
							Note: the Author won&apos;t see this until you add a Comment.
						</div>
					)}
				</div>
			)}

			{isOutdated && thread.kind === "line" && thread.snapshot.length > 0 && (
				<div className={styles.snapshotBox} data-testid="outdated-snapshot">
					<div className={styles.snapshotLabel}>Original snapshot</div>
					<pre className={styles.snapshotCode}>
						<code>{thread.snapshot.join("\n")}</code>
					</pre>
				</div>
			)}

			<div className={styles.comments}>
				{thread.comments.map((comment) => {
					const isEditing = editingId === comment.id;
					const authorName = formatCommentAuthor(comment);

					return (
						<div
							key={comment.id}
							className={styles.comment}
							data-comment-id={comment.id}
							data-comment-state={comment.state}
						>
							<div className={styles.commentMeta}>
								<span className={styles.author}>{authorName}</span>
								{comment.state === "draft" && (
									<span className={styles.draftBadge}>Draft</span>
								)}
								{comment.state === "draft" && !isEditing && (
									<span className={styles.commentActions}>
										<button
											type="button"
											className={styles.linkButton}
											onClick={() => startEditing(comment)}
											disabled={isBusy}
										>
											Edit
										</button>
										<button
											type="button"
											className={styles.deleteButton}
											onClick={() => void onDeleteComment(comment.id)}
											disabled={isBusy}
										>
											Delete
										</button>
									</span>
								)}
							</div>

							{isEditing ? (
								<form
									className={styles.editForm}
									onSubmit={(event) => void handleSaveEdit(event, comment.id)}
								>
									<textarea
										className={styles.textarea}
										value={editBody}
										onChange={(event) => setEditBody(event.target.value)}
										rows={3}
										disabled={isBusy}
										aria-label="Edit draft comment"
									/>
									<div className={styles.formActions}>
										<button
											type="button"
											className={styles.secondaryButton}
											onClick={cancelEditing}
											disabled={isBusy}
										>
											Cancel
										</button>
										<button
											type="submit"
											className={styles.primaryButton}
											disabled={editBody.trim().length === 0 || isBusy}
										>
											Save
										</button>
									</div>
								</form>
							) : (
								<Markdown>{comment.body}</Markdown>
							)}
						</div>
					);
				})}
			</div>

			<form
				className={styles.replyForm}
				onSubmit={(event) => void handleReplySubmit(event)}
			>
				<textarea
					className={styles.textarea}
					value={replyBody}
					onChange={(event) => setReplyBody(event.target.value)}
					placeholder="Reply (saved as Draft)…"
					rows={2}
					disabled={isBusy}
					aria-label={`Reply to thread #${thread.id}`}
				/>
				<div className={styles.formActions}>
					{isSubmitted && thread.pendingStatus === null && (
						<>
							<button
								type="button"
								className={styles.secondaryButton}
								disabled={isBusy}
								onClick={() => void onSetPendingStatus(thread.id, statusAction)}
							>
								{statusAction === "resolve" ? "Resolve" : "Reopen"}
							</button>
							<button
								type="button"
								className={styles.secondaryButton}
								disabled={!hasReplyText || isBusy}
								onClick={() => void handleCommentAndChangeStatus()}
							>
								{statusAction === "resolve"
									? "Comment and resolve"
									: "Comment and reopen"}
							</button>
						</>
					)}
					<button
						type="submit"
						className={styles.primaryButton}
						disabled={!hasReplyText || isBusy}
					>
						Comment
					</button>
				</div>
			</form>
		</article>
	);
}

/** Formats the display author label for a Comment. */
function formatCommentAuthor(comment: CommentDto): string {
	if (comment.role === "reviewer") {
		return comment.label ?? "Reviewer";
	}
	return comment.label ?? "Author";
}

/** Formats the display label for whoever resolved a Thread (ST4). */
function formatResolver(thread: ThreadDto): string {
	if (thread.resolvedByRole === "author") {
		return thread.resolvedByLabel ?? "Author";
	}
	return thread.resolvedByLabel ?? "Reviewer";
}
