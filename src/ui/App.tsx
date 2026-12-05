import { useEffect, useMemo, useState } from "react";
import type {
	CreateThreadRequest,
	ThreadDto,
	ThreadPosition,
} from "../shared/index.js";
import styles from "./App.module.css";
import {
	useAddComment,
	useCreateThread,
	useDeleteComment,
	useDiff,
	useEditComment,
	useReviewState,
	useSubmitReview,
} from "./api/index.js";
import { DiffView, type DisplayLineThread } from "./components/DiffView.js";
import { FileSidebar } from "./components/FileSidebar.js";
import { ReloadBanner } from "./components/ReloadBanner.js";
import { SubmitBar } from "./components/SubmitBar.js";
import { WorkspaceThreads } from "./components/WorkspaceThreads.js";
import { useUiEvents } from "./events/index.js";

/**
 * Root UI shell for the local code review SPA.
 *
 * Connects live SSE invalidations (`useUiEvents`), maintains the tab title count (U4),
 * renders the `<SubmitBar>`, `<FileSidebar>`, `<WorkspaceThreads>`, and the selected
 * file in `<DiffView>` with inline Threads and Draft composition.
 */
export function App() {
	const [diskChanged, setDiskChanged] = useState(false);
	useUiEvents({
		onDiskChanged: () => setDiskChanged(true),
	});

	const diffQuery = useDiff();
	const reviewStateQuery = useReviewState();
	const createThreadMutation = useCreateThread();
	const addCommentMutation = useAddComment();
	const editCommentMutation = useEditComment();
	const deleteCommentMutation = useDeleteComment();
	const submitMutation = useSubmitReview();

	const [selectedPath, setSelectedPath] = useState<string | null>(null);

	const waitingOnReviewer = reviewStateQuery.data?.waitingOnReviewer ?? 0;
	useEffect(() => {
		document.title = `(${waitingOnReviewer}) lcr`;
	}, [waitingOnReviewer]);

	const files = diffQuery.data?.files ?? [];
	const selectedFile = useMemo(() => {
		if (files.length === 0) {
			return null;
		}
		if (selectedPath !== null) {
			const match = files.find((file) => file.path === selectedPath);
			if (match !== undefined) {
				return match;
			}
		}
		return files[0] ?? null;
	}, [files, selectedPath]);

	const allThreads = reviewStateQuery.data?.threads ?? [];
	const draftCount = useMemo(
		() => countPendingDrafts(allThreads),
		[allThreads],
	);

	const workspaceThreads = useMemo(
		() => allThreads.filter((thread) => thread.kind === "workspace"),
		[allThreads],
	);

	const diffPositions = diffQuery.data?.positions ?? {};
	const selectedFileThreads = useMemo(() => {
		if (selectedFile === null) {
			return [];
		}
		return resolveFileDisplayThreads(
			allThreads,
			diffPositions,
			selectedFile.path,
		);
	}, [allThreads, diffPositions, selectedFile]);

	const isThreadMutationBusy =
		createThreadMutation.isPending ||
		addCommentMutation.isPending ||
		editCommentMutation.isPending ||
		deleteCommentMutation.isPending;

	const createError =
		createThreadMutation.error instanceof Error
			? createThreadMutation.error.message
			: null;

	const handleCreateThread = async (
		request: CreateThreadRequest,
	): Promise<void> => {
		await createThreadMutation.mutateAsync(request);
	};

	const handleReply = async (threadId: number, body: string): Promise<void> => {
		await addCommentMutation.mutateAsync({ threadId, body });
	};

	const handleEditComment = async (
		commentId: string,
		body: string,
	): Promise<void> => {
		await editCommentMutation.mutateAsync({ commentId, body });
	};

	const handleDeleteComment = async (commentId: string): Promise<void> => {
		await deleteCommentMutation.mutateAsync(commentId);
	};

	const handleSubmit = async (): Promise<void> => {
		await submitMutation.mutateAsync();
	};

	const handleReload = (): void => {
		// Clear the banner flag before starting the refetch so any disk-changed event
		// arriving while the reload is in flight brings the banner back (DESIGN §7).
		setDiskChanged(false);
		void diffQuery.refetch();
	};

	return (
		<div className={styles.shell}>
			<header className={styles.topbar}>
				<span className={styles.brand}>lcr</span>
				<div className={styles.topbarActions}>
					<SubmitBar
						draftCount={draftCount}
						onSubmit={handleSubmit}
						isSubmitting={submitMutation.isPending}
					/>
					<button
						type="button"
						className={styles.reloadButton}
						disabled={diffQuery.isFetching}
						onClick={handleReload}
					>
						{diffQuery.isFetching ? "Reloading…" : "Reload"}
					</button>
				</div>
			</header>

			<ReloadBanner
				visible={diskChanged}
				isReloading={diffQuery.isFetching}
				onReload={handleReload}
			/>

			<div className={styles.body}>
				<FileSidebar
					files={files}
					selectedPath={selectedFile?.path ?? null}
					onSelectFile={setSelectedPath}
				/>

				<main className={styles.main}>
					<WorkspaceThreads
						threads={workspaceThreads}
						base={diffQuery.data?.base}
						onCreateThread={handleCreateThread}
						onReply={handleReply}
						onEditComment={handleEditComment}
						onDeleteComment={handleDeleteComment}
						isBusy={isThreadMutationBusy}
					/>

					{diffQuery.isPending ? (
						<div className={styles.statusMessage}>Loading diff…</div>
					) : diffQuery.isError ? (
						<div className={styles.errorMessage} role="alert">
							{diffQuery.error instanceof Error
								? diffQuery.error.message
								: "Failed to load diff."}
						</div>
					) : selectedFile === null ? (
						<div className={styles.statusMessage}>
							No changed files in this workspace.
						</div>
					) : (
						<DiffView
							file={selectedFile}
							layout="unified"
							base={diffQuery.data?.base}
							threads={selectedFileThreads}
							onCreateThread={handleCreateThread}
							onReply={handleReply}
							onEditComment={handleEditComment}
							onDeleteComment={handleDeleteComment}
							isBusy={isThreadMutationBusy}
							createError={createError}
						/>
					)}
				</main>
			</div>
		</div>
	);
}

/**
 * Counts all unsubmitted Reviewer Drafts (Draft Comments and pending status changes).
 */
function countPendingDrafts(threads: readonly ThreadDto[]): number {
	let count = 0;
	for (const thread of threads) {
		for (const comment of thread.comments) {
			if (comment.state === "draft") {
				count += 1;
			}
		}
		if (thread.pendingStatus !== null) {
			count += 1;
		}
	}
	return count;
}

/**
 * Maps Line Threads onto their display positions for `filePath` on the currently loaded diff.
 *
 * Positions come exclusively from `diffPositions` (the loaded `GET ui/diff` response).
 * A newly created Thread not yet present in `diffPositions` stays pinned at its original
 * clicked `(path, side, start..end)` — ignoring `curPath`/`curStart`/`curEnd` — until
 * the next Reload (DESIGN §7).
 */
function resolveFileDisplayThreads(
	threads: readonly ThreadDto[],
	diffPositions: Readonly<Record<string, ThreadPosition>>,
	filePath: string,
): DisplayLineThread[] {
	const result: DisplayLineThread[] = [];
	for (const thread of threads) {
		if (thread.kind !== "line") {
			continue;
		}
		const loadedPosition = diffPositions[String(thread.id)];
		const path = loadedPosition?.path ?? thread.path;
		if (path !== filePath) {
			continue;
		}
		result.push({
			thread,
			path,
			side: thread.side,
			start: loadedPosition?.start ?? thread.start,
			end: loadedPosition?.end ?? thread.end,
			outdated: loadedPosition?.outdated ?? false,
		});
	}
	return result;
}
