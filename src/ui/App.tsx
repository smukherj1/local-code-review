import { useMemo, useState } from "react";
import styles from "./App.module.css";
import { useDiff, useReviewState } from "./api/index.js";
import { DiffView } from "./components/DiffView.js";
import { FileSidebar } from "./components/FileSidebar.js";

/**
 * Root UI shell for the local code review SPA.
 *
 * Holds the changed-file sidebar and renders one selected file at a time in `<DiffView>`.
 */
export function App() {
	const diffQuery = useDiff();
	useReviewState();

	const [selectedPath, setSelectedPath] = useState<string | null>(null);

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

	return (
		<div className={styles.shell}>
			<header className={styles.topbar}>
				<span className={styles.brand}>lcr</span>
				<button
					type="button"
					className={styles.reloadButton}
					disabled={diffQuery.isFetching}
					onClick={() => void diffQuery.refetch()}
				>
					{diffQuery.isFetching ? "Reloading…" : "Reload"}
				</button>
			</header>

			<div className={styles.body}>
				<FileSidebar
					files={files}
					selectedPath={selectedFile?.path ?? null}
					onSelectFile={setSelectedPath}
				/>

				<main className={styles.main}>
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
						<DiffView file={selectedFile} layout="unified" />
					)}
				</main>
			</div>
		</div>
	);
}
