import { useState } from "react";
import type {
	CreateThreadRequest,
	PendingStatusChange,
	ThreadDto,
} from "../../shared/index.js";
import { Composer } from "./Composer.js";
import { ThreadCard } from "./ThreadCard.js";
import styles from "./WorkspaceThreads.module.css";

/** Props for `<WorkspaceThreads>`. */
export type WorkspaceThreadsProps = {
	/** Workspace-level Threads (`kind === "workspace"`) in the active Review. */
	readonly threads: readonly ThreadDto[];
	/** Base SHA of the currently loaded diff (pinned if a new Workspace Thread starts the Review). */
	readonly base?: string;
	/** Creates a new Workspace Thread. */
	readonly onCreateThread: (
		request: CreateThreadRequest,
	) => void | Promise<void>;
	/** Adds a Draft reply to a Workspace Thread. */
	readonly onReply: (threadId: number, body: string) => void | Promise<void>;
	/** Edits a Draft Comment on a Workspace Thread. */
	readonly onEditComment: (
		commentId: string,
		body: string,
	) => void | Promise<void>;
	/** Deletes a Draft Comment on a Workspace Thread. */
	readonly onDeleteComment: (commentId: string) => void | Promise<void>;
	/** Drafts a pending `"resolve"` or `"reopen"` status change on a Workspace Thread. */
	readonly onSetPendingStatus?: (
		threadId: number,
		change: PendingStatusChange,
	) => void | Promise<void>;
	/** Undoes a drafted pending status change on a Workspace Thread. */
	readonly onClearPendingStatus?: (threadId: number) => void | Promise<void>;
	/** Disables mutation controls while a request is in flight. */
	readonly isBusy?: boolean;
};

/**
 * Displays the Workspace-level Threads list alongside a "New Workspace Thread" composer toggle.
 *
 * @param props - Workspace Threads and mutation callbacks.
 */
export function WorkspaceThreads({
	threads,
	base,
	onCreateThread,
	onReply,
	onEditComment,
	onDeleteComment,
	onSetPendingStatus,
	onClearPendingStatus,
	isBusy = false,
}: WorkspaceThreadsProps) {
	const [isComposing, setIsComposing] = useState(false);

	const handleCreate = async (request: CreateThreadRequest): Promise<void> => {
		await onCreateThread(request);
		setIsComposing(false);
	};

	return (
		<section className={styles.section} aria-label="Workspace Threads">
			<div className={styles.header}>
				<span className={styles.title}>
					Workspace Threads ({threads.length})
				</span>
				{!isComposing && (
					<button
						type="button"
						className={styles.newButton}
						onClick={() => setIsComposing(true)}
						disabled={isBusy}
					>
						New Workspace Thread
					</button>
				)}
			</div>

			{isComposing && (
				<div className={styles.composerWrap}>
					<Composer
						target={{ kind: "workspace", base }}
						onSubmit={handleCreate}
						onCancel={() => setIsComposing(false)}
						isSubmitting={isBusy}
					/>
				</div>
			)}

			{threads.length > 0 && (
				<div className={styles.list}>
					{threads.map((thread) => (
						<ThreadCard
							key={thread.id}
							thread={thread}
							onReply={onReply}
							onEditComment={onEditComment}
							onDeleteComment={onDeleteComment}
							onSetPendingStatus={onSetPendingStatus}
							onClearPendingStatus={onClearPendingStatus}
							isBusy={isBusy}
						/>
					))}
				</div>
			)}
		</section>
	);
}
