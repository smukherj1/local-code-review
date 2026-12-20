import path from "node:path";
import type { CommentSide, ReviewComment } from "../store/index.js";

/** Git refs representing the Before Side in VS Code's built-in Source Control diffs. */
const BEFORE_GIT_REFS: ReadonlySet<string> = new Set(["~", "HEAD"]);

/** Git ref representing the staged index (After Side) in VS Code Source Control diffs. */
const INDEX_GIT_REF = "";

/**
 * Minimal structural representation of a VS Code `Uri`, keeping this module free of `vscode`.
 */
export type UriLike = {
	/** URI scheme (for example `"file"` or `"git"`). */
	readonly scheme: string;
	/** Local filesystem path of the document. */
	readonly fsPath: string;
	/** Raw query string (JSON-encoded `{ path, ref }` for `git:` URIs). */
	readonly query: string;
};

/**
 * Parsed payload of a `git:` URI query created by VS Code's `vscode.git` extension.
 */
export type GitUriQuery = {
	/** Filesystem path recorded in the `git:` URI query. */
	readonly path: string;
	/** Git ref (`"~"`, `"HEAD"`, `""` for index, commit SHA, or merge stage). */
	readonly ref: string;
	/** Present only on submodule documents, which are out of scope for v1. */
	readonly submoduleOf?: string;
};

/**
 * Repo-relative path and Side resolved from a document URI.
 */
export type DocumentClassification = {
	/** Repo-root-relative POSIX path. */
	readonly path: string;
	/** Comment Side (`"after"` or `"before"`). */
	readonly side: CommentSide;
};

/**
 * Descriptor instructing the extension which `file:` or `git:` URI to construct.
 */
export type TargetUriDescriptor = {
	/** Target URI scheme (`"file"` or `"git"`). */
	readonly scheme: "file" | "git";
	/** Absolute local filesystem path for the target file. */
	readonly fsPath: string;
	/** Query string (`""` for `file:`, serialized `{ path, ref }` for `git:`). */
	readonly query: string;
};

/**
 * Zero-based inclusive line range matching VS Code's `Range.start.line` / `Range.end.line`.
 */
export type ZeroBasedLineRange = {
	/** Zero-based starting line number. */
	readonly startLine: number;
	/** Zero-based ending line number (`>= startLine`). */
	readonly endLine: number;
};

/**
 * One-based inclusive line range matching `comments.json`.
 */
export type OneBasedLineRange = {
	/** One-based starting line number. */
	readonly startLine: number;
	/** One-based ending line number (`>= startLine`). */
	readonly endLine: number;
};

/**
 * Converts an absolute filesystem path inside `repoRoot` to a repo-relative POSIX path.
 *
 * Returns `null` when `fsPath` is equal to `repoRoot`, outside `repoRoot`, or inside `.git/`.
 *
 * @param repoRoot - Absolute path to the repository working-tree root.
 * @param fsPath - Absolute filesystem path to normalize.
 * @returns Repo-relative POSIX path, or `null` if out of scope.
 */
export function toRepoRelativePosixPath(
	repoRoot: string,
	fsPath: string,
): string | null {
	const resolvedRoot = path.resolve(repoRoot);
	const resolvedPath = path.resolve(fsPath);
	const relative = path.relative(resolvedRoot, resolvedPath);

	if (
		relative.length === 0 ||
		relative.startsWith("..") ||
		path.isAbsolute(relative)
	) {
		return null;
	}

	const posix = relative.split(path.sep).join("/");
	// Exclude files inside the .git directory itself.
	if (posix === ".git" || posix.startsWith(".git/")) {
		return null;
	}

	return posix;
}

/**
 * Parses a `git:` URI query string produced by `vscode.git` (`toGitUri`).
 *
 * Returns `null` if the query is not valid JSON or lacks string `path`/`ref` fields.
 *
 * @param query - Raw `uri.query` string.
 * @returns Parsed `GitUriQuery`, or `null` on invalid format.
 */
export function parseGitUriQuery(query: string): GitUriQuery | null {
	if (query.length === 0) {
		return null;
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(query);
	} catch {
		return null;
	}

	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		return null;
	}

	const record = parsed as Record<string, unknown>;
	if (typeof record.path !== "string" || typeof record.ref !== "string") {
		return null;
	}

	if (record.submoduleOf !== undefined) {
		if (typeof record.submoduleOf !== "string") {
			return null;
		}
		return {
			path: record.path,
			ref: record.ref,
			submoduleOf: record.submoduleOf,
		};
	}

	return { path: record.path, ref: record.ref };
}

/**
 * Classifies a VS Code document URI into a repo-relative POSIX path and Comment Side.
 *
 * Rules (DESIGN §5.1):
 * - `file:` inside `repoRoot` (excluding `.git/`) -> `side: "after"`.
 * - `git:` without `submoduleOf`, inside `repoRoot`:
 *   - `ref` in `{"~", "HEAD"}` -> `side: "before"`.
 *   - `ref === ""` (git index) -> `side: "after"`.
 *   - All other refs (commit SHAs, conflict stages `~1`/`~2`/`~3`) -> `null`.
 * - All other schemes or paths -> `null`.
 *
 * @param uri - Document URI to classify.
 * @param repoRoot - Absolute path to the repository working-tree root.
 * @returns Classification result, or `null` if the document is not commentable.
 */
export function classifyDocumentUri(
	uri: UriLike,
	repoRoot: string,
): DocumentClassification | null {
	if (uri.scheme === "file") {
		const relPath = toRepoRelativePosixPath(repoRoot, uri.fsPath);
		return relPath === null ? null : { path: relPath, side: "after" };
	}

	if (uri.scheme !== "git") {
		return null;
	}

	const parsed = parseGitUriQuery(uri.query);
	if (parsed === null || parsed.submoduleOf !== undefined) {
		return null;
	}

	const relPath = toRepoRelativePosixPath(repoRoot, parsed.path);
	if (relPath === null) {
		return null;
	}

	if (BEFORE_GIT_REFS.has(parsed.ref)) {
		return { path: relPath, side: "before" };
	}
	if (parsed.ref === INDEX_GIT_REF) {
		return { path: relPath, side: "after" };
	}
	return null;
}

/**
 * Builds a `TargetUriDescriptor` for a `git:` document matching `vscode.git`'s `toGitUri`
 * exact JSON key order (`{ path, ref }`).
 *
 * @param repoRoot - Absolute path to the repository working-tree root.
 * @param repoRelativePosixPath - Repo-root-relative POSIX file path.
 * @param ref - Git ref string (`"~"`, `"HEAD"`, or `""`).
 * @returns Descriptor for creating a VS Code `git:` URI.
 */
export function buildGitUriDescriptor(
	repoRoot: string,
	repoRelativePosixPath: string,
	ref: "~" | "HEAD" | "",
): TargetUriDescriptor {
	const fsPath = resolveAbsPath(repoRoot, repoRelativePosixPath);
	return {
		scheme: "git",
		fsPath,
		query: JSON.stringify({ path: fsPath, ref }),
	};
}

/**
 * Builds a `TargetUriDescriptor` for a workspace `file:` document.
 *
 * @param repoRoot - Absolute path to the repository working-tree root.
 * @param repoRelativePosixPath - Repo-root-relative POSIX file path.
 * @returns Descriptor for creating a VS Code `file:` URI.
 */
export function buildFileUriDescriptor(
	repoRoot: string,
	repoRelativePosixPath: string,
): TargetUriDescriptor {
	return {
		scheme: "file",
		fsPath: resolveAbsPath(repoRoot, repoRelativePosixPath),
		query: "",
	};
}

/**
 * Selects the exact `file:` or `git:` URI a `CommentThread` should attach to (DESIGN §5.1).
 *
 * @param comment - Stored Comment needing a target URI.
 * @param repoRoot - Absolute path to the repository working-tree root.
 * @param openDocuments - URIs currently open in `vscode.workspace.textDocuments`.
 * @param fileExists - Predicate reporting whether the working-tree file exists on disk.
 * @returns The URI descriptor for attaching the `CommentThread`.
 */
export function resolveTargetUri(
	comment: Pick<ReviewComment, "path" | "side">,
	repoRoot: string,
	openDocuments: readonly UriLike[],
	fileExists: (fsPath: string) => boolean,
): TargetUriDescriptor {
	if (comment.side === "before") {
		// Prefer an already-open before-side git document so the thread attaches immediately.
		for (const docUri of openDocuments) {
			const classification = classifyDocumentUri(docUri, repoRoot);
			if (
				classification !== null &&
				classification.path === comment.path &&
				classification.side === "before" &&
				docUri.scheme === "git"
			) {
				return {
					scheme: "git",
					fsPath: docUri.fsPath,
					query: docUri.query,
				};
			}
		}

		const absPath = resolveAbsPath(repoRoot, comment.path);
		// Staged/unstaged deletions require `ref: "HEAD"` because `ref: "~"` fails on staged deletions.
		const defaultRef = fileExists(absPath) ? "~" : "HEAD";
		return buildGitUriDescriptor(repoRoot, comment.path, defaultRef);
	}

	let openIndexUri: TargetUriDescriptor | null = null;
	for (const docUri of openDocuments) {
		const classification = classifyDocumentUri(docUri, repoRoot);
		if (
			classification === null ||
			classification.path !== comment.path ||
			classification.side !== "after"
		) {
			continue;
		}
		if (docUri.scheme === "file") {
			return buildFileUriDescriptor(repoRoot, comment.path);
		}
		if (docUri.scheme === "git" && openIndexUri === null) {
			openIndexUri = {
				scheme: "git",
				fsPath: docUri.fsPath,
				query: docUri.query,
			};
		}
	}

	return openIndexUri ?? buildFileUriDescriptor(repoRoot, comment.path);
}

/**
 * Reports whether an existing thread should be rebound when a document opens.
 *
 * @param comment - Stored Comment bound to the thread.
 * @param currentUri - URI currently attached to the `CommentThread`.
 * @param openedUri - URI of the newly opened document.
 * @param repoRoot - Absolute path to the repository working-tree root.
 * @returns `true` if `openedUri` matches the Comment's path/Side and differs from `currentUri`.
 */
export function shouldRebindThread(
	comment: Pick<ReviewComment, "path" | "side">,
	currentUri: UriLike,
	openedUri: UriLike,
	repoRoot: string,
): boolean {
	const classification = classifyDocumentUri(openedUri, repoRoot);
	if (classification === null) {
		return false;
	}
	if (
		classification.path !== comment.path ||
		classification.side !== comment.side
	) {
		return false;
	}
	return uriKey(openedUri) !== uriKey(currentUri);
}

/**
 * Converts a 0-based inclusive VS Code line range to a 1-based inclusive store line range.
 *
 * @param range - Zero-based line range from VS Code.
 * @returns One-based inclusive line range for `comments.json`.
 */
export function toOneBasedLineRange(
	range: ZeroBasedLineRange,
): OneBasedLineRange {
	return {
		startLine: range.startLine + 1,
		endLine: range.endLine + 1,
	};
}

/**
 * Converts a 1-based inclusive store line range to a 0-based inclusive VS Code line range.
 *
 * @param range - One-based line range from `comments.json`.
 * @returns Zero-based inclusive line range for constructing a VS Code `Range`.
 */
export function toZeroBasedLineRange(
	range: OneBasedLineRange,
): ZeroBasedLineRange {
	return {
		startLine: range.startLine - 1,
		endLine: range.endLine - 1,
	};
}

/**
 * Produces a stable string identity for comparing URIs including exact query strings.
 *
 * @param uri - URI to key.
 * @returns Unique comparison key encoding scheme, filesystem path, and query string.
 */
export function uriKey(uri: UriLike): string {
	return `${uri.scheme}\0${uri.fsPath}\0${uri.query}`;
}

/**
 * Resolves a repo-relative POSIX path to an absolute platform path under `repoRoot`.
 */
function resolveAbsPath(
	repoRoot: string,
	repoRelativePosixPath: string,
): string {
	return path.resolve(repoRoot, ...repoRelativePosixPath.split("/"));
}
