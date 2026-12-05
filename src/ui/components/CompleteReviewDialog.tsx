import styles from "./CompleteReviewDialog.module.css";

/** Props for `<CompleteReviewDialog>`. */
export type CompleteReviewDialogProps = {
	/** Whether the confirmation dialog is visible. */
	readonly open: boolean;
	/** Ids of Open Threads remaining in the active Review (returned in 409 `open-threads`). */
	readonly openThreadIds: readonly number[];
	/** Count of unsubmitted Drafts (Comments and pending status changes) in the active Review. */
	readonly draftCount: number;
	/** True while the confirmed completion request is in flight. */
	readonly isCompleting?: boolean;
	/** Optional error message if the confirmed completion request fails. */
	readonly error?: string | null;
	/** Invoked when the Reviewer confirms completing the Review. */
	readonly onConfirm: () => void | Promise<void>;
	/** Invoked when the Reviewer cancels and closes the dialog. */
	readonly onCancel: () => void;
};

/**
 * Confirmation modal shown when completing a Review that still has Open Threads (R3).
 *
 * Lists the remaining Open Thread ids and unsubmitted Draft count returned by the server's
 * `409 open-threads` response, and explains that Drafts remain unsubmitted.
 *
 * @param props - Dialog visibility, remaining Open Threads, Draft count, and action handlers.
 */
export function CompleteReviewDialog({
	open,
	openThreadIds,
	draftCount,
	isCompleting = false,
	error = null,
	onConfirm,
	onCancel,
}: CompleteReviewDialogProps) {
	if (!open) {
		return null;
	}

	const draftLabel =
		draftCount === 1
			? "1 unsubmitted draft"
			: `${draftCount} unsubmitted drafts`;

	return (
		<div className={styles.backdrop}>
			<div
				className={styles.dialog}
				role="dialog"
				aria-modal="true"
				aria-labelledby="complete-review-dialog-title"
				data-testid="complete-review-dialog"
			>
				<h2 id="complete-review-dialog-title" className={styles.title}>
					Complete Review with open Threads?
				</h2>
				<p className={styles.description}>
					This Review still has open Threads. Unsubmitted Drafts will stay in
					the Completed Review as Drafts and will not be sent.
				</p>

				<div className={styles.section}>
					<div className={styles.sectionLabel}>
						Open Threads ({openThreadIds.length})
					</div>
					<ul className={styles.threadList} data-testid="complete-open-threads">
						{openThreadIds.map((id) => (
							<li key={id} className={styles.threadItem}>
								#{id}
							</li>
						))}
					</ul>
				</div>

				<div className={styles.draftSummary} data-testid="complete-draft-count">
					{draftLabel}
				</div>

				{error !== null && (
					<div className={styles.error} role="alert">
						{error}
					</div>
				)}

				<div className={styles.actions}>
					<button
						type="button"
						className={styles.cancelButton}
						onClick={onCancel}
						disabled={isCompleting}
					>
						Cancel
					</button>
					<button
						type="button"
						className={styles.confirmButton}
						onClick={() => void onConfirm()}
						disabled={isCompleting}
					>
						{isCompleting ? "Completing…" : "Complete Review"}
					</button>
				</div>
			</div>
		</div>
	);
}
