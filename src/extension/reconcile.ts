import type { ReviewComment } from "../store/index.js";

/**
 * Snapshot of a currently managed `CommentThread` used to diff against disk state.
 */
export type ActiveThreadSnapshot = {
	/** Comment ID owned by this thread. */
	readonly id: number;
	/** Stable comparison key of the thread's current URI. */
	readonly uriKey: string;
	/** Last rendered Comment snapshot on the thread. */
	readonly comment: ReviewComment;
};

/**
 * Minimal set of thread operations required to bring active VS Code threads in sync with disk.
 */
export type ReconcilePlan = {
	/** Comments that have no active thread and must be created. */
	readonly create: readonly ReviewComment[];
	/** Comments whose text, range, or status changed while the target URI stayed identical. */
	readonly update: readonly ReviewComment[];
	/** Comments whose target URI changed and must be disposed and recreated on the new URI. */
	readonly recreate: readonly ReviewComment[];
	/** IDs of active threads whose Comments no longer exist on disk. */
	readonly remove: readonly number[];
};

/**
 * Computes an idempotent reconciliation plan comparing desired Comments to active threads.
 *
 * Because `CommentThread.uri` is readonly in VS Code, any URI change is emitted in `recreate`
 * rather than `update`. Unchanged threads are omitted from all buckets to avoid flicker.
 *
 * @param desiredComments - Current Comments loaded from `comments.json`.
 * @param desiredUriKeys - Map from Comment ID to its resolved target `uriKey`.
 * @param activeThreads - Currently active thread snapshots keyed by Comment ID.
 * @returns Partitioned `ReconcilePlan`.
 */
export function computeReconcilePlan(
	desiredComments: readonly ReviewComment[],
	desiredUriKeys: ReadonlyMap<number, string>,
	activeThreads: ReadonlyMap<number, ActiveThreadSnapshot>,
): ReconcilePlan {
	const create: ReviewComment[] = [];
	const update: ReviewComment[] = [];
	const recreate: ReviewComment[] = [];
	const remove: number[] = [];
	const desiredIds = new Set<number>();

	for (const comment of desiredComments) {
		desiredIds.add(comment.id);
		const existing = activeThreads.get(comment.id);
		if (existing === undefined) {
			create.push(comment);
			continue;
		}

		const targetKey = desiredUriKeys.get(comment.id);
		if (targetKey !== undefined && existing.uriKey !== targetKey) {
			recreate.push(comment);
			continue;
		}

		if (!commentsEqual(existing.comment, comment)) {
			update.push(comment);
		}
	}

	for (const id of activeThreads.keys()) {
		if (!desiredIds.has(id)) {
			remove.push(id);
		}
	}

	return { create, update, recreate, remove };
}

/**
 * Checks whether two `ReviewComment` records are field-for-field identical.
 */
function commentsEqual(left: ReviewComment, right: ReviewComment): boolean {
	return (
		left.id === right.id &&
		left.path === right.path &&
		left.side === right.side &&
		left.startLine === right.startLine &&
		left.endLine === right.endLine &&
		left.body === right.body &&
		left.status === right.status
	);
}
