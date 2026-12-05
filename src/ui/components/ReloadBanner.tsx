import styles from "./ReloadBanner.module.css";

/** Props for `<ReloadBanner>`. */
export type ReloadBannerProps = {
	/** Whether files have changed on disk since the last Reload started. */
	readonly visible: boolean;
	/** Whether the diff query is currently refetching. */
	readonly isReloading: boolean;
	/** Invoked when the Reviewer clicks **Reload** (must clear `visible` before refetching). */
	readonly onReload: () => void;
};

/**
 * Displays a non-intrusive banner when the server reports `"disk-changed"`, letting the
 * Reviewer reload the diff explicitly without shifting lines under them (D6, DESIGN §7).
 *
 * @param props - Visibility flag, loading state, and reload callback.
 */
export function ReloadBanner({
	visible,
	isReloading,
	onReload,
}: ReloadBannerProps) {
	if (!visible) {
		return null;
	}

	return (
		<div className={styles.banner} role="status" data-testid="reload-banner">
			<span className={styles.message}>Files changed on disk.</span>
			<button
				type="button"
				className={styles.reloadButton}
				disabled={isReloading}
				onClick={onReload}
			>
				{isReloading ? "Reloading…" : "Reload"}
			</button>
		</div>
	);
}
