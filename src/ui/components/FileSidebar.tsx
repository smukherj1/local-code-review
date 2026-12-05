import { useMemo, useState } from "react";
import type { FileDiff, FileDiffStatus } from "../../shared/index.js";
import styles from "./FileSidebar.module.css";

/** Props for `<FileSidebar>`. */
export type FileSidebarProps = {
	/** Ordered list of changed files from the loaded diff. */
	readonly files: readonly FileDiff[];
	/** Full list of tracked and untracked non-ignored workspace paths from `GET ui/tree`. */
	readonly treeFiles?: readonly string[];
	/** Whether the full workspace tree is currently loading. */
	readonly isTreeLoading?: boolean;
	/** Unchanged workspace paths that have at least one Line Thread (U1). */
	readonly commentedUnchangedPaths?: readonly string[];
	/** Workspace-relative path of the currently selected file, or `null`. */
	readonly selectedPath: string | null;
	/** Callback invoked when the Reviewer selects a file from the sidebar. */
	readonly onSelectFile: (path: string) => void;
};

/**
 * Sidebar listing changed files by default, a separate **Commented** group for unchanged
 * files that have Line Threads, and a **Full tree** toggle covering the whole Workspace (U1).
 *
 * @param props - Changed files, full tree paths, commented unchanged paths, selection, and callback.
 */
export function FileSidebar({
	files,
	treeFiles = [],
	isTreeLoading = false,
	commentedUnchangedPaths = [],
	selectedPath,
	onSelectFile,
}: FileSidebarProps) {
	const [showFullTree, setShowFullTree] = useState(false);

	const statusByPath = useMemo(() => {
		const map = new Map<string, FileDiffStatus>();
		for (const file of files) {
			map.set(file.path, file.status);
		}
		return map;
	}, [files]);

	const commentedSet = useMemo(
		() => new Set(commentedUnchangedPaths),
		[commentedUnchangedPaths],
	);

	return (
		<aside className={styles.sidebar} aria-label="Workspace files">
			<div className={styles.toolbar}>
				<h2 className={styles.heading}>
					{showFullTree
						? `All files (${treeFiles.length})`
						: `Changed files (${files.length})`}
				</h2>
				<button
					type="button"
					className={
						showFullTree
							? `${styles.toggleButton} ${styles.toggleButtonActive}`
							: styles.toggleButton
					}
					aria-pressed={showFullTree}
					onClick={() => setShowFullTree((prev) => !prev)}
				>
					Full tree
				</button>
			</div>

			<div className={styles.scrollArea}>
				{showFullTree ? (
					isTreeLoading && treeFiles.length === 0 ? (
						<div className={styles.empty}>Loading tree…</div>
					) : treeFiles.length === 0 ? (
						<div className={styles.empty}>No files in workspace.</div>
					) : (
						<ul className={styles.list} data-testid="full-tree-list">
							{treeFiles.map((filePath) => {
								const isSelected = filePath === selectedPath;
								const status = statusByPath.get(filePath);
								return (
									<li key={filePath}>
										<button
											type="button"
											className={
												isSelected
													? `${styles.itemButton} ${styles.selected}`
													: styles.itemButton
											}
											aria-current={isSelected ? "true" : undefined}
											onClick={() => onSelectFile(filePath)}
										>
											{status !== undefined ? (
												<span
													className={`${styles.status} ${getStatusClass(status)}`}
													title={status}
												>
													{getStatusLetter(status)}
												</span>
											) : (
												<span
													className={`${styles.status} ${styles.statusUnchanged}`}
													title={
														commentedSet.has(filePath)
															? "unchanged (commented)"
															: "unchanged"
													}
												>
													{commentedSet.has(filePath) ? "•" : ""}
												</span>
											)}
											<span className={styles.path} title={filePath}>
												{filePath}
											</span>
										</button>
									</li>
								);
							})}
						</ul>
					)
				) : (
					<>
						{files.length === 0 ? (
							<div className={styles.empty}>No changed files.</div>
						) : (
							<ul className={styles.list} data-testid="changed-files-list">
								{files.map((file) => {
									const isSelected = file.path === selectedPath;
									const statusClass = getStatusClass(file.status);
									return (
										<li key={file.path}>
											<button
												type="button"
												className={
													isSelected
														? `${styles.itemButton} ${styles.selected}`
														: styles.itemButton
												}
												aria-current={isSelected ? "true" : undefined}
												onClick={() => onSelectFile(file.path)}
											>
												<span
													className={`${styles.status} ${statusClass}`}
													title={file.status}
												>
													{getStatusLetter(file.status)}
												</span>
												<span className={styles.path} title={file.path}>
													{file.path}
												</span>
											</button>
										</li>
									);
								})}
							</ul>
						)}

						{commentedUnchangedPaths.length > 0 && (
							<section
								className={styles.group}
								aria-label="Commented files"
								data-testid="commented-group"
							>
								<h3 className={styles.groupHeading}>
									Commented ({commentedUnchangedPaths.length})
								</h3>
								<ul className={styles.list}>
									{commentedUnchangedPaths.map((filePath) => {
										const isSelected = filePath === selectedPath;
										return (
											<li key={filePath}>
												<button
													type="button"
													className={
														isSelected
															? `${styles.itemButton} ${styles.selected}`
															: styles.itemButton
													}
													aria-current={isSelected ? "true" : undefined}
													onClick={() => onSelectFile(filePath)}
												>
													<span
														className={`${styles.status} ${styles.statusCommented}`}
														title="unchanged (commented)"
													>
														•
													</span>
													<span className={styles.path} title={filePath}>
														{filePath}
													</span>
												</button>
											</li>
										);
									})}
								</ul>
							</section>
						)}
					</>
				)}
			</div>
		</aside>
	);
}

/** Returns the single-letter indicator for a file change status. */
function getStatusLetter(status: FileDiffStatus): string {
	switch (status) {
		case "added":
			return "A";
		case "deleted":
			return "D";
		case "modified":
			return "M";
		case "renamed":
			return "R";
		case "submodule":
			return "S";
		case "symlink":
			return "L";
	}
}

/** Returns the CSS Module color class for a file change status. */
function getStatusClass(status: FileDiffStatus): string {
	switch (status) {
		case "added":
			return styles.statusAdded ?? "";
		case "deleted":
			return styles.statusDeleted ?? "";
		case "modified":
			return styles.statusModified ?? "";
		case "renamed":
			return styles.statusRenamed ?? "";
		case "submodule":
			return styles.statusSubmodule ?? "";
		case "symlink":
			return styles.statusSymlink ?? "";
	}
}
