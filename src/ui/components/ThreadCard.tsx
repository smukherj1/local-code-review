import { type FormEvent, useState } from "react";
import type { CommentDto, ThreadDto } from "../../shared/index.js";
import { Markdown } from "./Markdown.js";
import styles from "./ThreadCard.module.css";

/** Props for `<ThreadCard>`. */
export type ThreadCardProps = {
	/** Thread (with ordered Comments including Reviewer Drafts) to display. */
	readonly thread: ThreadDto;
	/** Optional display range override (e.g. original range until next Reload). */
	readonly rangeLabel?: string;
	/** Adds a new Reviewer Draft reply Comment to this Thread. */
	readonly onReply: (threadId: number, body: string) => void | Promise<void>;
	/** Saves an edited body for an existing Reviewer Draft Comment. */
	readonly onEditComment: (
		commentId: string,
		body: string,
	) => void | Promise<void>;
	/** Deletes an existing Reviewer Draft Comment. */
	readonly onDeleteComment: (commentId: string) => void | Promise<void>;
	/** Disables mutation buttons while a request is in flight. */
	readonly isBusy?: boolean;
};

/**
 * Displays a single Thread with its Comments, Draft edit/delete controls, and a reply composer.
 *
 * @param props - Thread data and mutation callbacks for reply, edit, and delete.
 */
export function ThreadCard({
	thread,
	rangeLabel,
	onReply,
	onEditComment,
	onDeleteComment,
	isBusy = false,
}: ThreadCardProps) {
	const [replyBody, setReplyBody] = useState("");
	const [editingId, setEditingId] = useState<string | null>(null);
	const [editBody, setEditBody] = useState("");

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
		const trimmed = replyBody.trim();
		if (trimmed.length === 0 || isBusy) {
			return;
		}
		await onReply(thread.id, trimmed);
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
				<span className={styles.statusBadge}>{thread.status}</span>
				{thread.waitingOn !== null && (
					<span className={styles.waitingBadge}>
						Waiting on {thread.waitingOn}
					</span>
				)}
			</header>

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
					<button
						type="submit"
						className={styles.primaryButton}
						disabled={replyBody.trim().length === 0 || isBusy}
					>
						Reply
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
