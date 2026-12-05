import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import type {
	DiffResponse,
	FileContentResponse,
	ReviewerStateResponse,
	Side,
} from "../../shared/index.js";
import { fetchDiff, fetchFile, fetchReviewState } from "./client.js";

/**
 * TanStack Query cache keys for all Reviewer API queries.
 */
export const UI_QUERY_KEYS = {
	/** Cache key for `GET ui/state`. */
	reviewState: ["ui", "state"] as const,
	/** Cache key for `GET ui/diff`. */
	diff: ["ui", "diff"] as const,
	/**
	 * Builds the cache key for `GET ui/file`.
	 *
	 * @param snapshot - Snapshot tree SHA (or `null` when no diff is loaded).
	 * @param path - Workspace-relative file path (or `null` when none selected).
	 * @param side - Diff side (`"base"` or `"work"`).
	 */
	file: (snapshot: string | null, path: string | null, side: Side) =>
		["ui", "file", snapshot, path, side] as const,
};

/**
 * Queries the active Review, Threads (including Drafts), and Reviewer waiting-on count (`GET ui/state`).
 *
 * @returns TanStack Query result for `ReviewerStateResponse`.
 */
export function useReviewState(): UseQueryResult<ReviewerStateResponse> {
	return useQuery({
		queryKey: UI_QUERY_KEYS.reviewState,
		queryFn: ({ signal }) => fetchReviewState(signal),
	});
}

/**
 * Queries the snapshot diff (`GET ui/diff`).
 *
 * Configured to never refetch automatically (window focus, reconnect, or mount) because the diff
 * on screen must remain frozen until the Reviewer explicitly triggers a Reload (D6, DESIGN §7).
 *
 * @returns TanStack Query result for `DiffResponse`.
 */
export function useDiff(): UseQueryResult<DiffResponse> {
	return useQuery({
		queryKey: UI_QUERY_KEYS.diff,
		queryFn: ({ signal }) => fetchDiff(signal),
		staleTime: Number.POSITIVE_INFINITY,
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
		refetchOnMount: false,
		retry: false,
	});
}

/**
 * Queries full file content from a Base or snapshot tree (`GET ui/file`).
 *
 * Disabled automatically when `snapshot` or `path` is `null`. Since tree blobs are immutable for
 * a given `(snapshot, path, side)`, results never go stale.
 *
 * @param snapshot - Snapshot tree SHA from the loaded diff, or `null` before diff loads.
 * @param path - Workspace-relative file path, or `null` when no file is selected.
 * @param side - Diff side (`"base"` or `"work"`) to read.
 * @returns TanStack Query result for `FileContentResponse`.
 */
export function useFile(
	snapshot: string | null,
	path: string | null,
	side: Side,
): UseQueryResult<FileContentResponse> {
	return useQuery({
		queryKey: UI_QUERY_KEYS.file(snapshot, path, side),
		queryFn: ({ signal }) => {
			// Guard for type narrowing; TanStack Query only runs queryFn when `enabled` is true.
			if (snapshot === null || path === null) {
				throw new Error("Cannot fetch file without snapshot and path.");
			}
			return fetchFile(snapshot, path, side, signal);
		},
		enabled: snapshot !== null && path !== null,
		staleTime: Number.POSITIVE_INFINITY,
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
		retry: false,
	});
}
