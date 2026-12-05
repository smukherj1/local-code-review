import { MAX_UNTRACKED } from "../../shared/index.js";
import styles from "./RepoStateBanners.module.css";

/** Props for `<RepoStateBanners>`. */
export type RepoStateBannersProps = {
	/** Conflicted workspace-relative file paths reported by `git ls-files -u` (D5). */
	readonly conflicts: readonly string[];
	/** Whether the pinned Base tree is missing in git (DS5). */
	readonly baseMissing: boolean;
	/** Whether untracked non-ignored files exceeded `MAX_UNTRACKED` and sync stopped early (D4). */
	readonly untrackedOverflow?: boolean;
	/** Optional Base SHA shown in the base-missing banner. */
	readonly base?: string;
};

/**
 * Renders warning banners for repository states that affect the diff view:
 * - Merge/rebase conflicts (D5), listing the conflicted paths while showing conflict markers as content.
 * - Missing pinned Base (DS5), explaining that the diff is unavailable while Threads, Comments, and Submit keep working.
 *
 * @param props - Conflict path list, base-missing flag, and optional Base SHA.
 */
export function RepoStateBanners({
	conflicts,
	baseMissing,
	untrackedOverflow = false,
	base,
}: RepoStateBannersProps) {
	if (conflicts.length === 0 && !baseMissing && !untrackedOverflow) {
		return null;
	}

	return (
		<>
			{untrackedOverflow && (
				<div
					className={`${styles.banner} ${styles.warningBanner}`}
					role="alert"
					data-testid="untracked-overflow-banner"
				>
					<span className={styles.title}>
						Too many untracked files (over {MAX_UNTRACKED.toLocaleString()}) —
						did you forget a <code>.gitignore</code>?
					</span>
					<span className={styles.detail}>
						Sync paused before staging to avoid stalling. Ignore generated or
						dependency directories, then click Reload.
					</span>
				</div>
			)}

			{conflicts.length > 0 && (
				<div
					className={`${styles.banner} ${styles.warningBanner}`}
					role="alert"
					data-testid="conflicts-banner"
				>
					<span className={styles.title}>
						Merge conflicts detected in {conflicts.length}{" "}
						{conflicts.length === 1 ? "file" : "files"}.
					</span>
					<span className={styles.detail}>
						Conflict markers are shown as file content:{" "}
						<span className={styles.fileList}>{conflicts.join(", ")}</span>
					</span>
				</div>
			)}

			{baseMissing && (
				<div
					className={`${styles.banner} ${styles.errorBanner}`}
					role="alert"
					data-testid="base-missing-banner"
				>
					<span className={styles.title}>
						Pinned Base commit is no longer available in git
						{base ? ` (${base.slice(0, 7)})` : ""}.
					</span>
					<span className={styles.detail}>
						The diff cannot be displayed because the Base commit was pruned, but
						Threads, Comments, and Submit still work.
					</span>
				</div>
			)}
		</>
	);
}
