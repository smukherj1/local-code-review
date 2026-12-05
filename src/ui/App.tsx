import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
	CreateThreadRequest,
	DiffFileResponse,
	PendingStatusChange,
	ThreadDto,
	ThreadPosition,
} from "../shared/index.js";
import styles from "./App.module.css";
import {
	UiApiError,
	useAddComment,
	useClearPendingStatus,
	useCompleteReview,
	useCreateThread,
	useDeleteComment,
	useDiff,
	useEditComment,
	useLoadDiffFile,
	useReviewState,
	useSetPendingStatus,
	useSubmitReview,
	useTree,
} from "./api/index.js";
import { CompleteReviewDialog } from "./components/CompleteReviewDialog.js";
import {
	type DiffLayout,
	DiffView,
	type DiffViewFile,
	type DiffViewHandle,
	type DisplayLineThread,
} from "./components/DiffView.js";
import { FileSidebar } from "./components/FileSidebar.js";
import { FuzzyFinder } from "./components/FuzzyFinder.js";
import {
	type KeyboardShortcutHandlers,
	KeyboardShortcutsOverlay,
	useKeyboardShortcuts,
} from "./components/KeyboardShortcutsOverlay.js";
import { ReloadBanner } from "./components/ReloadBanner.js";
import { RepoStateBanners } from "./components/RepoStateBanners.js";
import { SubmitBar } from "./components/SubmitBar.js";
import { ThreadCard } from "./components/ThreadCard.js";
import { ThreadPanel } from "./components/ThreadPanel.js";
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
	const setPendingStatusMutation = useSetPendingStatus();
	const clearPendingStatusMutation = useClearPendingStatus();
	const submitMutation = useSubmitReview();
	const completeReviewMutation = useCompleteReview();
	const loadDiffFileMutation = useLoadDiffFile();

	const diffViewRef = useRef<DiffViewHandle | null>(null);
	const [selectedPath, setSelectedPath] = useState<string | null>(null);
	const [layout, setLayout] = useState<DiffLayout>("unified");
	const [fuzzyOpen, setFuzzyOpen] = useState(false);
	const [threadPanelOpen, setThreadPanelOpen] = useState(false);
	const [activeThreadId, setActiveThreadId] = useState<number | null>(null);
	const [shortcutsOpen, setShortcutsOpen] = useState(false);
	const [loadedDiffFiles, setLoadedDiffFiles] = useState<
		Record<string, DiffFileResponse>
	>({});
	const [loadCollapsedError, setLoadCollapsedError] = useState<string | null>(
		null,
	);
	const [completeDialog, setCompleteDialog] = useState<{
		readonly openThreadIds: readonly number[];
		readonly draftCount: number;
	} | null>(null);
	const [completeError, setCompleteError] = useState<string | null>(null);

	const waitingOnReviewer = reviewStateQuery.data?.waitingOnReviewer ?? 0;
	useEffect(() => {
		document.title = `(${waitingOnReviewer}) lcr`;
	}, [waitingOnReviewer]);

	useEffect(() => {
		const handleGlobalKeyDown = (event: KeyboardEvent): void => {
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "p") {
				event.preventDefault();
				setFuzzyOpen((prev) => !prev);
			}
		};
		window.addEventListener("keydown", handleGlobalKeyDown);
		return () => window.removeEventListener("keydown", handleGlobalKeyDown);
	}, []);

	const diffPayload = diffQuery.data?.diff;
	const snapshotSha = diffQuery.data?.snapshot ?? "";
	const treeQuery = useTree(snapshotSha.length > 0 ? snapshotSha : null);
	const treeFiles = treeQuery?.data?.files ?? [];
	const files = diffPayload?.kind === "ok" ? diffPayload.files : [];
	const conflicts = diffQuery.data?.conflicts ?? [];
	const untrackedOverflow = diffQuery.data?.untrackedOverflow ?? false;
	const isBaseMissing = diffPayload?.kind === "base-missing";
	const selectedFile = useMemo<DiffViewFile | null>(() => {
		if (selectedPath !== null) {
			const changed = files.find((file) => file.path === selectedPath);
			if (changed !== undefined) {
				const loaded = loadedDiffFiles[`${snapshotSha}:${changed.path}`];
				if (loaded === undefined) {
					return changed;
				}
				return {
					...changed,
					reviewable: loaded.reviewable,
					hunks: loaded.hunks,
				};
			}
			return { path: selectedPath, status: "unchanged" };
		}
		const firstChanged = files[0] ?? null;
		if (firstChanged === null) {
			return null;
		}
		const loaded = loadedDiffFiles[`${snapshotSha}:${firstChanged.path}`];
		if (loaded === undefined) {
			return firstChanged;
		}
		return {
			...firstChanged,
			reviewable: loaded.reviewable,
			hunks: loaded.hunks,
		};
	}, [files, selectedPath, loadedDiffFiles, snapshotSha]);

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
	const allLineThreads = useMemo(
		() => resolveAllDisplayLineThreads(allThreads, diffPositions),
		[allThreads, diffPositions],
	);
	const selectedFileThreads = useMemo(() => {
		if (selectedFile === null) {
			return [];
		}
		return allLineThreads.filter((item) => item.path === selectedFile.path);
	}, [allLineThreads, selectedFile]);

	const commentedUnchangedPaths = useMemo(() => {
		const changedPaths = new Set(files.map((file) => file.path));
		const unique = new Set<string>();
		for (const item of allLineThreads) {
			if (!changedPaths.has(item.path)) {
				unique.add(item.path);
			}
		}
		return [...unique].sort();
	}, [files, allLineThreads]);

	const isThreadMutationBusy =
		createThreadMutation.isPending ||
		addCommentMutation.isPending ||
		editCommentMutation.isPending ||
		deleteCommentMutation.isPending ||
		setPendingStatusMutation.isPending ||
		clearPendingStatusMutation.isPending;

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

	const handleSetPendingStatus = async (
		threadId: number,
		change: PendingStatusChange,
	): Promise<void> => {
		await setPendingStatusMutation.mutateAsync({ threadId, change });
	};

	const handleClearPendingStatus = async (threadId: number): Promise<void> => {
		await clearPendingStatusMutation.mutateAsync(threadId);
	};

	const handleSubmit = async (): Promise<void> => {
		await submitMutation.mutateAsync();
	};

	const handleSelectThread = useCallback(
		(thread: ThreadDto): void => {
			setActiveThreadId(thread.id);
			if (thread.kind === "line") {
				const loaded = diffPositions[String(thread.id)];
				const targetPath = loaded?.path ?? thread.path;
				setSelectedPath(targetPath);
				queueMicrotask(() => {
					diffViewRef.current?.scrollToThread(thread.id);
				});
			}
		},
		[diffPositions],
	);

	const navigablePaths = useMemo(() => {
		const paths = files.map((file) => file.path);
		for (const unchangedPath of commentedUnchangedPaths) {
			paths.push(unchangedPath);
		}
		return paths;
	}, [files, commentedUnchangedPaths]);

	const shortcutHandlers = useMemo<KeyboardShortcutHandlers>(() => {
		const stepFile = (delta: 1 | -1): void => {
			if (navigablePaths.length === 0) {
				return;
			}
			const currentIdx =
				selectedFile !== null ? navigablePaths.indexOf(selectedFile.path) : -1;
			const nextIdx =
				currentIdx < 0
					? 0
					: (currentIdx + delta + navigablePaths.length) %
						navigablePaths.length;
			const target = navigablePaths[nextIdx];
			if (target !== undefined) {
				setSelectedPath(target);
			}
		};

		const stepThread = (delta: 1 | -1): void => {
			if (allThreads.length === 0) {
				return;
			}
			const currentIdx =
				activeThreadId !== null
					? allThreads.findIndex((t) => t.id === activeThreadId)
					: -1;
			const nextIdx =
				currentIdx < 0
					? delta > 0
						? 0
						: allThreads.length - 1
					: (currentIdx + delta + allThreads.length) % allThreads.length;
			const target = allThreads[nextIdx];
			if (target !== undefined) {
				handleSelectThread(target);
			}
		};

		const resolveActiveThread = (): void => {
			const target =
				allThreads.find((t) => t.id === activeThreadId) ??
				selectedFileThreads[0]?.thread ??
				null;
			if (target === null) {
				return;
			}
			const hasSubmitted = target.comments.some((c) => c.state === "submitted");
			if (!hasSubmitted || target.status !== "open") {
				return;
			}
			void setPendingStatusMutation.mutateAsync({
				threadId: target.id,
				change: "resolve",
			});
		};

		return {
			onNextFile: () => stepFile(1),
			onPrevFile: () => stepFile(-1),
			onNextHunk: () => diffViewRef.current?.nextHunk(),
			onPrevHunk: () => diffViewRef.current?.prevHunk(),
			onNextThread: () => stepThread(1),
			onPrevThread: () => stepThread(-1),
			onStartComment: () => diffViewRef.current?.startComment(),
			onSubmit: () => {
				if (draftCount > 0 && !submitMutation.isPending) {
					void submitMutation.mutateAsync();
				}
			},
			onResolveThread: resolveActiveThread,
			onToggleHelp: () => setShortcutsOpen((prev) => !prev),
		};
	}, [
		navigablePaths,
		selectedFile,
		allThreads,
		activeThreadId,
		selectedFileThreads,
		draftCount,
		submitMutation,
		setPendingStatusMutation,
		handleSelectThread,
	]);

	useKeyboardShortcuts(shortcutHandlers, !fuzzyOpen && completeDialog === null);

	const handleCompleteReview = async (): Promise<void> => {
		setCompleteError(null);
		try {
			await completeReviewMutation.mutateAsync({ confirm: false });
			setCompleteDialog(null);
		} catch (error) {
			if (error instanceof UiApiError && error.code === "open-threads") {
				setCompleteDialog({
					openThreadIds: error.openThreadIds ?? [],
					draftCount: error.draftCount ?? 0,
				});
				return;
			}
			setCompleteError(
				error instanceof Error ? error.message : "Failed to complete review.",
			);
		}
	};

	const handleConfirmCompleteReview = async (): Promise<void> => {
		setCompleteError(null);
		try {
			await completeReviewMutation.mutateAsync({ confirm: true });
			setCompleteDialog(null);
		} catch (error) {
			setCompleteError(
				error instanceof Error ? error.message : "Failed to complete review.",
			);
		}
	};

	const hasActiveReview =
		reviewStateQuery.data !== undefined &&
		reviewStateQuery.data.review !== null;
	const showNoActiveReview =
		reviewStateQuery.data !== undefined &&
		reviewStateQuery.data.review === null;

	const handleReload = (): void => {
		// Clear the banner flag before starting the refetch so any disk-changed event
		// arriving while the reload is in flight brings the banner back (DESIGN §7).
		setDiskChanged(false);
		setLoadCollapsedError(null);
		void diffQuery.refetch();
	};

	const handleLoadAnyway = async (filePath: string): Promise<void> => {
		if (snapshotSha.length === 0) {
			return;
		}
		setLoadCollapsedError(null);
		try {
			const loaded = await loadDiffFileMutation.mutateAsync({
				snapshot: snapshotSha,
				path: filePath,
			});
			setLoadedDiffFiles((prev) => ({
				...prev,
				[`${snapshotSha}:${filePath}`]: loaded,
			}));
		} catch (error) {
			setLoadCollapsedError(
				error instanceof Error ? error.message : "Failed to load file diff.",
			);
		}
	};

	return (
		<div className={styles.shell}>
			<header className={styles.topbar}>
				<div className={styles.brandGroup}>
					<span className={styles.brand}>lcr</span>
					{showNoActiveReview && (
						<span className={styles.reviewStatus} data-testid="review-status">
							No active review
						</span>
					)}
				</div>
				<div className={styles.topbarActions}>
					<button
						type="button"
						className={styles.goToFileButton}
						disabled={snapshotSha.length === 0}
						onClick={() => setFuzzyOpen(true)}
					>
						Go to file
					</button>
					<button
						type="button"
						className={styles.goToFileButton}
						aria-pressed={threadPanelOpen}
						onClick={() => setThreadPanelOpen((prev) => !prev)}
					>
						Threads ({allThreads.length})
					</button>
					<button
						type="button"
						className={styles.goToFileButton}
						aria-label="Keyboard shortcuts"
						onClick={() => setShortcutsOpen(true)}
					>
						?
					</button>
					<SubmitBar
						draftCount={draftCount}
						onSubmit={handleSubmit}
						isSubmitting={submitMutation.isPending}
					/>
					{hasActiveReview && (
						<button
							type="button"
							className={styles.completeButton}
							disabled={completeReviewMutation.isPending}
							onClick={() => void handleCompleteReview()}
						>
							{completeReviewMutation.isPending
								? "Completing…"
								: "Complete Review"}
						</button>
					)}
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

			<RepoStateBanners
				conflicts={conflicts}
				baseMissing={isBaseMissing}
				untrackedOverflow={untrackedOverflow}
				base={diffQuery.data?.base}
			/>

			<div className={styles.body}>
				<FileSidebar
					files={files}
					treeFiles={treeFiles}
					isTreeLoading={treeQuery?.isPending ?? false}
					commentedUnchangedPaths={commentedUnchangedPaths}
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
						onSetPendingStatus={handleSetPendingStatus}
						onClearPendingStatus={handleClearPendingStatus}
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
					) : isBaseMissing ? (
						<div className={styles.baseMissingThreads}>
							{allLineThreads.length === 0 ? (
								<div className={styles.statusMessage}>
									Diff unavailable while the pinned Base commit is missing.
								</div>
							) : (
								allLineThreads.map((item) => (
									<ThreadCard
										key={item.thread.id}
										thread={item.thread}
										rangeLabel={formatBaseMissingRange(item)}
										outdated={item.outdated}
										onReply={handleReply}
										onEditComment={handleEditComment}
										onDeleteComment={handleDeleteComment}
										onSetPendingStatus={handleSetPendingStatus}
										onClearPendingStatus={handleClearPendingStatus}
										isBusy={isThreadMutationBusy}
									/>
								))
							)}
						</div>
					) : selectedFile === null ? (
						<div className={styles.statusMessage}>
							No changed files in this workspace.
						</div>
					) : (
						<DiffView
							file={selectedFile}
							layout={layout}
							onLayoutChange={setLayout}
							base={diffQuery.data?.base}
							snapshot={snapshotSha}
							threads={selectedFileThreads}
							onCreateThread={handleCreateThread}
							onReply={handleReply}
							onEditComment={handleEditComment}
							onDeleteComment={handleDeleteComment}
							onSetPendingStatus={handleSetPendingStatus}
							onClearPendingStatus={handleClearPendingStatus}
							isBusy={isThreadMutationBusy}
							createError={createError}
							onLoadAnyway={handleLoadAnyway}
							isLoadingCollapsed={loadDiffFileMutation.isPending}
							loadCollapsedError={loadCollapsedError}
							navRef={diffViewRef}
						/>
					)}
				</main>

				{threadPanelOpen && (
					<ThreadPanel
						threads={allThreads}
						positions={diffPositions}
						selectedThreadId={activeThreadId}
						onSelectThread={handleSelectThread}
						onClose={() => setThreadPanelOpen(false)}
					/>
				)}
			</div>

			<CompleteReviewDialog
				open={completeDialog !== null}
				openThreadIds={completeDialog?.openThreadIds ?? []}
				draftCount={completeDialog?.draftCount ?? 0}
				isCompleting={completeReviewMutation.isPending}
				error={completeError}
				onConfirm={handleConfirmCompleteReview}
				onCancel={() => {
					setCompleteDialog(null);
					setCompleteError(null);
				}}
			/>

			<FuzzyFinder
				open={fuzzyOpen}
				files={treeFiles}
				onSelect={setSelectedPath}
				onClose={() => setFuzzyOpen(false)}
			/>

			<KeyboardShortcutsOverlay
				open={shortcutsOpen}
				onClose={() => setShortcutsOpen(false)}
			/>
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
 * Maps all Line Threads onto their display positions on the currently loaded diff.
 *
 * Positions come exclusively from `diffPositions` (the loaded `GET ui/diff` response).
 * A newly created Thread not yet present in `diffPositions` stays pinned at its original
 * clicked `(path, side, start..end)` — ignoring `curPath`/`curStart`/`curEnd` — until
 * the next Reload (DESIGN §7).
 */
function resolveAllDisplayLineThreads(
	threads: readonly ThreadDto[],
	diffPositions: Readonly<Record<string, ThreadPosition>>,
): DisplayLineThread[] {
	const result: DisplayLineThread[] = [];
	for (const thread of threads) {
		if (thread.kind !== "line") {
			continue;
		}
		const loadedPosition = diffPositions[String(thread.id)];
		result.push({
			thread,
			path: loadedPosition?.path ?? thread.path,
			side: thread.side,
			start: loadedPosition?.start ?? thread.start,
			end: loadedPosition?.end ?? thread.end,
			outdated: loadedPosition?.outdated ?? false,
		});
	}
	return result;
}

/** Formats a Line Thread's path and range label when shown outside `<DiffView>` (DS5). */
function formatBaseMissingRange(item: DisplayLineThread): string {
	const range =
		item.start === item.end ? `L${item.start}` : `L${item.start}–L${item.end}`;
	return `${item.path} (${item.side} ${range})`;
}
