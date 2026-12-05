import { useMemo, useState } from "react";
import type {
	Role,
	ThreadDto,
	ThreadPosition,
	ThreadStatus,
} from "../../shared/index.js";
import styles from "./ThreadPanel.module.css";

/** Filter option for Thread status in `<ThreadPanel>`. */
export type ThreadStatusFilter = "all" | ThreadStatus;

/** Filter option for Thread waiting-on role in `<ThreadPanel>`. */
export type ThreadWaitingFilter = "all" | Role;

/** Sort order option for `<ThreadPanel>`. */
export type ThreadSortOrder = "latest-activity" | "id";

/** Props for `<ThreadPanel>` (U3). */
export type ThreadPanelProps = {
	/** All Threads in the active Review (both Line and Workspace Threads). */
	readonly threads: readonly ThreadDto[];
	/** Loaded diff positions keyed by stringified Thread id, used for location and Outdated status. */
	readonly positions?: Readonly<Record<string, ThreadPosition>>;
	/** Currently focused Thread id, highlighted in the list. */
	readonly selectedThreadId?: number | null;
	/** Called when the Reviewer selects a Thread from the panel. */
	readonly onSelectThread: (thread: ThreadDto) => void;
	/** Optional callback to collapse/close the panel. */
	readonly onClose?: () => void;
};

/**
 * Computes the epoch millisecond timestamp of the latest activity on `thread`
 * (the newest Comment timestamp or status transition) for U3 sorting.
 *
 * @param thread - Thread DTO to inspect.
 * @returns Epoch milliseconds of the latest Comment or status change, or `0` if none.
 */
export function threadLatestActivity(thread: ThreadDto): number {
	let latest = Math.max(thread.resolvedAt ?? 0, thread.reopenedAt ?? 0);
	for (const comment of thread.comments) {
		const ts = Math.max(comment.createdAt, comment.updatedAt);
		if (ts > latest) {
			latest = ts;
		}
	}
	return latest;
}

/**
 * Sidebar panel listing every Thread in the active Review, with filters for status,
 * Outdated, and waiting-on, and sorting by latest activity or Thread id (U3).
 *
 * @param props - Active Threads, loaded diff positions, selection state, and callbacks.
 */
export function ThreadPanel({
	threads,
	positions = {},
	selectedThreadId = null,
	onSelectThread,
	onClose,
}: ThreadPanelProps) {
	const [statusFilter, setStatusFilter] = useState<ThreadStatusFilter>("all");
	const [waitingFilter, setWaitingFilter] =
		useState<ThreadWaitingFilter>("all");
	const [outdatedOnly, setOutdatedOnly] = useState(false);
	const [sortOrder, setSortOrder] =
		useState<ThreadSortOrder>("latest-activity");

	const visibleItems = useMemo(() => {
		const filtered = threads.filter((thread) => {
			if (statusFilter !== "all" && thread.status !== statusFilter) {
				return false;
			}
			if (waitingFilter !== "all" && thread.waitingOn !== waitingFilter) {
				return false;
			}
			if (outdatedOnly && !isThreadOutdated(thread, positions)) {
				return false;
			}
			return true;
		});

		const sorted = [...filtered];
		if (sortOrder === "latest-activity") {
			sorted.sort((a, b) => {
				const diff = threadLatestActivity(b) - threadLatestActivity(a);
				return diff !== 0 ? diff : b.id - a.id;
			});
		} else {
			sorted.sort((a, b) => a.id - b.id);
		}
		return sorted;
	}, [
		threads,
		positions,
		statusFilter,
		waitingFilter,
		outdatedOnly,
		sortOrder,
	]);

	return (
		<aside
			className={styles.panel}
			aria-label="Threads"
			data-testid="thread-panel"
		>
			<div className={styles.header}>
				<h2 className={styles.title}>
					Threads ({visibleItems.length}/{threads.length})
				</h2>
				{onClose !== undefined && (
					<button
						type="button"
						className={styles.closeButton}
						onClick={onClose}
						aria-label="Close thread panel"
					>
						Close
					</button>
				)}
			</div>

			<div className={styles.controls}>
				<div className={styles.controlRow}>
					<label className={styles.controlLabel} htmlFor="lcr-tp-status">
						Status
					</label>
					<select
						id="lcr-tp-status"
						className={styles.select}
						value={statusFilter}
						onChange={(event) =>
							setStatusFilter(event.target.value as ThreadStatusFilter)
						}
					>
						<option value="all">All</option>
						<option value="open">Open</option>
						<option value="resolved">Resolved</option>
					</select>
				</div>

				<div className={styles.controlRow}>
					<label className={styles.controlLabel} htmlFor="lcr-tp-waiting">
						Waiting on
					</label>
					<select
						id="lcr-tp-waiting"
						className={styles.select}
						value={waitingFilter}
						onChange={(event) =>
							setWaitingFilter(event.target.value as ThreadWaitingFilter)
						}
					>
						<option value="all">Anyone</option>
						<option value="reviewer">Reviewer</option>
						<option value="author">Author</option>
					</select>
				</div>

				<div className={styles.controlRow}>
					<label className={styles.controlLabel} htmlFor="lcr-tp-sort">
						Sort
					</label>
					<select
						id="lcr-tp-sort"
						className={styles.select}
						value={sortOrder}
						onChange={(event) =>
							setSortOrder(event.target.value as ThreadSortOrder)
						}
					>
						<option value="latest-activity">Latest activity</option>
						<option value="id">Thread #</option>
					</select>
				</div>

				<label className={styles.checkboxLabel}>
					<input
						type="checkbox"
						checked={outdatedOnly}
						onChange={(event) => setOutdatedOnly(event.target.checked)}
					/>
					Outdated only
				</label>
			</div>

			{visibleItems.length === 0 ? (
				<div className={styles.empty}>No matching threads.</div>
			) : (
				<ul className={styles.list}>
					{visibleItems.map((thread) => {
						const outdated = isThreadOutdated(thread, positions);
						const isSelected = selectedThreadId === thread.id;
						const latestComment = thread.comments[thread.comments.length - 1];
						const preview = latestComment
							? firstLinePreview(latestComment.body)
							: "(no comments)";
						return (
							<li
								key={thread.id}
								className={styles.item}
								data-testid={`thread-panel-item-${thread.id}`}
							>
								<button
									type="button"
									className={`${styles.itemButton} ${isSelected ? styles.itemButtonSelected : ""}`}
									onClick={() => onSelectThread(thread)}
								>
									<div className={styles.itemMeta}>
										<span className={styles.threadId}>#{thread.id}</span>
										<span
											className={`${styles.badge} ${thread.status === "open" ? styles.badgeOpen : ""}`}
										>
											{thread.status === "open" ? "Open" : "Resolved"}
										</span>
										{outdated && (
											<span
												className={`${styles.badge} ${styles.badgeOutdated}`}
											>
												Outdated
											</span>
										)}
										{thread.waitingOn !== null && (
											<span className={styles.badge}>
												Waiting on {thread.waitingOn}
											</span>
										)}
									</div>
									<div className={styles.location}>
										{formatThreadLocation(thread, positions)}
									</div>
									<div className={styles.preview}>{preview}</div>
								</button>
							</li>
						);
					})}
				</ul>
			)}
		</aside>
	);
}

/**
 * Determines whether `thread` is Outdated according to the loaded diff's `positions`,
 * falling back to the Thread DTO's `outdated` flag when no diff position is present.
 */
function isThreadOutdated(
	thread: ThreadDto,
	positions: Readonly<Record<string, ThreadPosition>>,
): boolean {
	if (thread.kind !== "line") {
		return false;
	}
	const loaded = positions[String(thread.id)];
	return loaded !== undefined ? loaded.outdated : thread.outdated;
}

/** Formats the location summary for a Thread item in `<ThreadPanel>`. */
function formatThreadLocation(
	thread: ThreadDto,
	positions: Readonly<Record<string, ThreadPosition>>,
): string {
	if (thread.kind === "workspace") {
		return "Workspace";
	}
	const loaded = positions[String(thread.id)];
	const path = loaded?.path ?? thread.path;
	const start = loaded?.start ?? thread.start;
	const end = loaded?.end ?? thread.end;
	return start === end ? `${path}:${start}` : `${path}:${start}-${end}`;
}

/** Extracts a single-line preview of a Comment body for compact list rendering. */
function firstLinePreview(body: string): string {
	const firstLine = body.trim().split("\n")[0] ?? "";
	return firstLine.length > 0 ? firstLine : "(empty)";
}
