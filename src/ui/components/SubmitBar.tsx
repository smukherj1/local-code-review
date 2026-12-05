import styles from "./SubmitBar.module.css";

/** Props for `<SubmitBar>`. */
export type SubmitBarProps = {
	/** Total number of pending Reviewer Drafts (Comments and pending status changes). */
	readonly draftCount: number;
	/** Invoked when the Reviewer clicks **Submit**. */
	readonly onSubmit: () => void | Promise<void>;
	/** True while the Submit request is in flight. */
	readonly isSubmitting?: boolean;
};

/**
 * Displays the pending Reviewer Draft count and the **Submit** button.
 *
 * @param props - Draft count, submit handler, and in-flight state.
 */
export function SubmitBar({
	draftCount,
	onSubmit,
	isSubmitting = false,
}: SubmitBarProps) {
	const label = draftCount === 1 ? "1 draft" : `${draftCount} drafts`;

	return (
		<div className={styles.bar} data-testid="submit-bar">
			<span className={styles.count} data-testid="draft-count">
				{label}
			</span>
			<button
				type="button"
				className={styles.submitButton}
				disabled={draftCount === 0 || isSubmitting}
				onClick={() => void onSubmit()}
			>
				{isSubmitting ? "Submitting…" : "Submit"}
			</button>
		</div>
	);
}
