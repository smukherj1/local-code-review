import type { FileDiff, FileDiffStatus } from "../../shared/index.js";
import styles from "./FileSidebar.module.css";

/** Props for `<FileSidebar>`. */
export type FileSidebarProps = {
	/** Ordered list of changed files from the loaded diff. */
	readonly files: readonly FileDiff[];
	/** Workspace-relative path of the currently selected file, or `null`. */
	readonly selectedPath: string | null;
	/** Callback invoked when the Reviewer selects a file from the sidebar. */
	readonly onSelectFile: (path: string) => void;
};

/**
 * Sidebar listing all changed files in the current diff and letting the Reviewer select one.
 *
 * @param props - Changed files, active selection, and selection handler.
 */
export function FileSidebar({
	files,
	selectedPath,
	onSelectFile,
}: FileSidebarProps) {
	return (
		<aside className={styles.sidebar} aria-label="Changed files">
			<h2 className={styles.heading}>Changed files ({files.length})</h2>
			{files.length === 0 ? (
				<div className={styles.empty}>No changed files.</div>
			) : (
				<ul className={styles.list}>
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
