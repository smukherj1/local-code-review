import {
	type UseMutationResult,
	type UseQueryResult,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import type {
	CommentDto,
	CompleteReviewRequest,
	CompleteReviewResponse,
	CreateThreadRequest,
	DeleteCommentResponse,
	DiffFileResponse,
	DiffResponse,
	FileContentResponse,
	PendingStatusChange,
	ReviewerStateResponse,
	Side,
	SubmitResponse,
	ThreadDto,
	TreeResponse,
} from "../../shared/index.js";
import {
	addComment,
	clearPendingStatus,
	completeReview,
	createThread,
	deleteComment,
	editComment,
	fetchDiff,
	fetchDiffFile,
	fetchFile,
	fetchReviewState,
	fetchTree,
	setPendingStatus,
	submitReview,
} from "./client.js";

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
	file: (
		snapshot: string | null,
		path: string | null,
		side: Side,
		force = false,
	) => ["ui", "file", snapshot, path, side, force] as const,
	/**
	 * Builds the cache key for `GET ui/diff/file` ("Load anyway").
	 *
	 * @param snapshot - Snapshot tree SHA (or `null`).
	 * @param path - Workspace-relative file path (or `null`).
	 */
	diffFile: (snapshot: string | null, path: string | null) =>
		["ui", "diff", "file", snapshot, path] as const,
	/**
	 * Builds the cache key for `GET ui/tree`.
	 *
	 * @param snapshot - Snapshot tree SHA (or `null` when no diff is loaded).
	 */
	tree: (snapshot: string | null) => ["ui", "tree", snapshot] as const,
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
	force = false,
): UseQueryResult<FileContentResponse> {
	return useQuery({
		queryKey: UI_QUERY_KEYS.file(snapshot, path, side, force),
		queryFn: ({ signal }) => {
			// Guard for type narrowing; TanStack Query only runs queryFn when `enabled` is true.
			if (snapshot === null || path === null) {
				throw new Error("Cannot fetch file without snapshot and path.");
			}
			return fetchFile(snapshot, path, side, signal, force);
		},
		enabled: snapshot !== null && path !== null,
		staleTime: Number.POSITIVE_INFINITY,
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
		retry: false,
	});
}

/**
 * Queries the full file list for a frozen snapshot tree (`GET ui/tree`) (U1, U2).
 *
 * Disabled when `snapshot` is `null` or empty. Because snapshot trees are immutable, results
 * never go stale until a Reload yields a new snapshot SHA.
 *
 * @param snapshot - Snapshot tree SHA from the loaded diff, or `null` before diff loads.
 * @returns TanStack Query result for `TreeResponse`.
 */
export function useTree(snapshot: string | null): UseQueryResult<TreeResponse> {
	const enabled = snapshot !== null && snapshot.length > 0;
	return useQuery({
		queryKey: UI_QUERY_KEYS.tree(snapshot),
		queryFn: ({ signal }) => {
			if (!enabled) {
				throw new Error("Cannot fetch tree without snapshot.");
			}
			return fetchTree(snapshot, signal);
		},
		enabled,
		staleTime: Number.POSITIVE_INFINITY,
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
		retry: false,
	});
}

/** Input variables for `useLoadDiffFile`. */
export type LoadDiffFileVariables = {
	/** Snapshot tree SHA from the loaded diff. */
	readonly snapshot: string;
	/** Workspace-relative path of the collapsed file to load. */
	readonly path: string;
};

/**
 * Mutation hook for loading hunks of a collapsed file on demand (`GET ui/diff/file`, "Load anyway").
 *
 * @returns TanStack Mutation result resolving to `DiffFileResponse`.
 */
export function useLoadDiffFile(): UseMutationResult<
	DiffFileResponse,
	Error,
	LoadDiffFileVariables
> {
	return useMutation({
		mutationFn: ({ snapshot, path }: LoadDiffFileVariables) =>
			fetchDiffFile(snapshot, path),
	});
}

/** Input variables for `useAddComment`. */
export type AddCommentVariables = {
	/** Numeric sequence identifier of the target Thread. */
	readonly threadId: number;
	/** Markdown body of the Draft reply Comment. */
	readonly body: string;
};

/** Input variables for `useEditComment`. */
export type EditCommentVariables = {
	/** ULID of the Draft Comment to edit. */
	readonly commentId: string;
	/** Replacement Markdown body. */
	readonly body: string;
};

/** Input variables for `useSetPendingStatus`. */
export type SetPendingStatusVariables = {
	/** Numeric sequence identifier of the target Thread. */
	readonly threadId: number;
	/** Drafted status transition (`"resolve"` or `"reopen"`). */
	readonly change: PendingStatusChange;
};

/**
 * Mutation hook for creating a Line or Workspace Thread (`POST ui/threads`).
 *
 * Invalidates the Review state query after a successful commit.
 *
 * @returns TanStack Mutation result resolving to the created `ThreadDto`.
 */
export function useCreateThread(): UseMutationResult<
	ThreadDto,
	Error,
	CreateThreadRequest
> {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (request: CreateThreadRequest) => createThread(request),
		onSuccess: () => {
			void queryClient.invalidateQueries({
				queryKey: UI_QUERY_KEYS.reviewState,
			});
		},
	});
}

/**
 * Mutation hook for adding a Reviewer Draft reply (`POST ui/threads/:id/comments`).
 *
 * Invalidates the Review state query after a successful commit.
 *
 * @returns TanStack Mutation result resolving to the created `CommentDto`.
 */
export function useAddComment(): UseMutationResult<
	CommentDto,
	Error,
	AddCommentVariables
> {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: ({ threadId, body }: AddCommentVariables) =>
			addComment(threadId, { body }),
		onSuccess: () => {
			void queryClient.invalidateQueries({
				queryKey: UI_QUERY_KEYS.reviewState,
			});
		},
	});
}

/**
 * Mutation hook for editing a Reviewer Draft Comment (`PATCH ui/comments/:id`).
 *
 * Invalidates the Review state query after a successful commit.
 *
 * @returns TanStack Mutation result resolving to the updated `CommentDto`.
 */
export function useEditComment(): UseMutationResult<
	CommentDto,
	Error,
	EditCommentVariables
> {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: ({ commentId, body }: EditCommentVariables) =>
			editComment(commentId, { body }),
		onSuccess: () => {
			void queryClient.invalidateQueries({
				queryKey: UI_QUERY_KEYS.reviewState,
			});
		},
	});
}

/**
 * Mutation hook for deleting a Reviewer Draft Comment (`DELETE ui/comments/:id`).
 *
 * Invalidates the Review state query after a successful commit.
 *
 * @returns TanStack Mutation result resolving to `DeleteCommentResponse`.
 */
export function useDeleteComment(): UseMutationResult<
	DeleteCommentResponse,
	Error,
	string
> {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (commentId: string) => deleteComment(commentId),
		onSuccess: () => {
			void queryClient.invalidateQueries({
				queryKey: UI_QUERY_KEYS.reviewState,
			});
		},
	});
}

/**
 * Mutation hook for submitting all Reviewer Drafts and pending status changes (`POST ui/submit`).
 *
 * Invalidates the Review state query after a successful commit.
 *
 * @returns TanStack Mutation result resolving to `SubmitResponse`.
 */
export function useSubmitReview(): UseMutationResult<
	SubmitResponse,
	Error,
	void
> {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: () => submitReview(),
		onSuccess: () => {
			void queryClient.invalidateQueries({
				queryKey: UI_QUERY_KEYS.reviewState,
			});
		},
	});
}

/**
 * Mutation hook for drafting a pending `"resolve"` or `"reopen"` change on a Thread
 * (`PUT ui/threads/:id/pending-status`).
 *
 * Invalidates the Review state query after a successful commit.
 *
 * @returns TanStack Mutation result resolving to the updated `ThreadDto`.
 */
export function useSetPendingStatus(): UseMutationResult<
	ThreadDto,
	Error,
	SetPendingStatusVariables
> {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: ({ threadId, change }: SetPendingStatusVariables) =>
			setPendingStatus(threadId, { change }),
		onSuccess: () => {
			void queryClient.invalidateQueries({
				queryKey: UI_QUERY_KEYS.reviewState,
			});
		},
	});
}

/**
 * Mutation hook for undoing a drafted pending status change (`DELETE ui/threads/:id/pending-status`).
 *
 * Invalidates the Review state query after a successful commit.
 *
 * @returns TanStack Mutation result resolving to the updated `ThreadDto`.
 */
export function useClearPendingStatus(): UseMutationResult<
	ThreadDto,
	Error,
	number
> {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (threadId: number) => clearPendingStatus(threadId),
		onSuccess: () => {
			void queryClient.invalidateQueries({
				queryKey: UI_QUERY_KEYS.reviewState,
			});
		},
	});
}

/**
 * Mutation hook for completing the active Review (`POST ui/review/complete`).
 *
 * Invalidates the Review state query after a successful completion.
 *
 * @returns TanStack Mutation result resolving to `CompleteReviewResponse`.
 */
export function useCompleteReview(): UseMutationResult<
	CompleteReviewResponse,
	Error,
	CompleteReviewRequest
> {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (request: CompleteReviewRequest) => completeReview(request),
		onSuccess: () => {
			void queryClient.invalidateQueries({
				queryKey: UI_QUERY_KEYS.reviewState,
			});
		},
	});
}
