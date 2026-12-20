import { readComments, writeComments } from "./io.js";
import {
	type AddCommentInput,
	COMMENT_SIDES,
	COMMENT_STATUSES,
	type CommentSide,
	type CommentStatus,
	type CommentStoreData,
	createEmptyStore,
	parseCommentStore,
	type ReviewComment,
	STORE_VERSION,
	StoreError,
	type StoreErrorCode,
	validateAddCommentInput,
} from "./schema.js";
import { resolveWorkspace, type WorkspacePaths } from "./workspace.js";

export type {
	AddCommentInput,
	CommentSide,
	CommentStatus,
	CommentStoreData,
	ReviewComment,
	StoreErrorCode,
	WorkspacePaths,
};
export {
	COMMENT_SIDES,
	COMMENT_STATUSES,
	createEmptyStore,
	parseCommentStore,
	readComments,
	resolveWorkspace,
	STORE_VERSION,
	StoreError,
	writeComments,
};

/**
 * Appends a new Open Comment to `storeFile`, assigning `nextId` and incrementing it.
 *
 * Side effects: Reads and atomically writes `storeFile`.
 *
 * @param storeFile - Absolute path to `<git-dir>/lcr/comments.json`.
 * @param input - New Comment fields (`path`, `side`, `startLine`, `endLine`, `body`).
 * @returns The newly created `ReviewComment`.
 * @throws {StoreError} With `"invalid-input"` for bad fields, or read/write/schema errors.
 */
export async function addComment(
	storeFile: string,
	input: AddCommentInput,
): Promise<ReviewComment> {
	validateAddCommentInput(input);
	const store = await readComments(storeFile);
	const comment: ReviewComment = {
		id: store.nextId,
		path: input.path,
		side: input.side,
		startLine: input.startLine,
		endLine: input.endLine,
		body: input.body,
		status: "open",
	};

	await writeComments(storeFile, {
		version: store.version,
		nextId: store.nextId + 1,
		comments: [...store.comments, comment],
	});

	return comment;
}

/**
 * Replaces the body text of an existing Comment.
 *
 * Side effects: Reads and atomically writes `storeFile`.
 *
 * @param storeFile - Absolute path to `<git-dir>/lcr/comments.json`.
 * @param id - ID of the Comment to update.
 * @param body - Replacement body text.
 * @returns The updated `ReviewComment`.
 * @throws {StoreError} With `"unknown-comment-id"` if `id` does not exist.
 */
export async function editComment(
	storeFile: string,
	id: number,
	body: string,
): Promise<ReviewComment> {
	const store = await readComments(storeFile);
	const index = store.comments.findIndex((comment) => comment.id === id);
	const existing = store.comments[index];
	if (index === -1 || existing === undefined) {
		throw new StoreError(
			"unknown-comment-id",
			`Comment #${id} does not exist.`,
		);
	}

	const updated: ReviewComment = { ...existing, body };
	const comments = [...store.comments];
	comments[index] = updated;
	await writeComments(storeFile, {
		version: store.version,
		nextId: store.nextId,
		comments,
	});

	return updated;
}

/**
 * Deletes a single Comment by ID.
 *
 * Preserves `nextId` so subsequent Comments do not reuse deleted IDs during a review round.
 * Side effects: Reads and atomically writes `storeFile`.
 *
 * @param storeFile - Absolute path to `<git-dir>/lcr/comments.json`.
 * @param id - ID of the Comment to remove.
 * @throws {StoreError} With `"unknown-comment-id"` if `id` does not exist.
 */
export async function deleteComment(
	storeFile: string,
	id: number,
): Promise<void> {
	const store = await readComments(storeFile);
	const remaining = store.comments.filter((comment) => comment.id !== id);
	if (remaining.length === store.comments.length) {
		throw new StoreError(
			"unknown-comment-id",
			`Comment #${id} does not exist.`,
		);
	}

	await writeComments(storeFile, {
		version: store.version,
		nextId: store.nextId,
		comments: remaining,
	});
}

/**
 * Marks one or more Comments as `"resolved"`.
 *
 * Validates that every requested ID exists before writing so an unknown ID never produces a
 * partial update. Resolving an already-resolved Comment succeeds idempotently.
 * Side effects: Reads `storeFile`, and writes atomically when any Comment changes status.
 *
 * @param storeFile - Absolute path to `<git-dir>/lcr/comments.json`.
 * @param ids - Non-empty list of Comment IDs to resolve.
 * @returns The resolved `ReviewComment` records in the order requested.
 * @throws {StoreError} With `"unknown-comment-id"` if any ID is missing, or `"invalid-input"` if `ids` is empty.
 */
export async function resolveComments(
	storeFile: string,
	ids: readonly number[],
): Promise<readonly ReviewComment[]> {
	if (ids.length === 0) {
		throw new StoreError(
			"invalid-input",
			"At least one comment id must be provided to resolve.",
		);
	}

	const store = await readComments(storeFile);
	const byId = new Map<number, ReviewComment>(
		store.comments.map((comment) => [comment.id, comment]),
	);

	for (const id of ids) {
		if (!byId.has(id)) {
			throw new StoreError(
				"unknown-comment-id",
				`Comment #${id} does not exist.`,
			);
		}
	}

	const targetIds = new Set(ids);
	let changed = false;
	const updatedComments = store.comments.map((comment) => {
		if (!targetIds.has(comment.id) || comment.status === "resolved") {
			return comment;
		}
		changed = true;
		return { ...comment, status: "resolved" as const };
	});

	if (changed) {
		await writeComments(storeFile, {
			version: store.version,
			nextId: store.nextId,
			comments: updatedComments,
		});
	}

	const updatedById = new Map<number, ReviewComment>(
		updatedComments.map((comment) => [comment.id, comment]),
	);
	return ids.map((id) => {
		const comment = updatedById.get(id);
		if (comment === undefined) {
			throw new StoreError(
				"unknown-comment-id",
				`Comment #${id} does not exist.`,
			);
		}
		return comment;
	});
}

/**
 * Marks a Resolved Comment as `"open"` again.
 *
 * Succeeds idempotently if the Comment is already `"open"`.
 * Side effects: Reads `storeFile`, and writes atomically if its status changes.
 *
 * @param storeFile - Absolute path to `<git-dir>/lcr/comments.json`.
 * @param id - ID of the Comment to reopen.
 * @returns The updated `ReviewComment`.
 * @throws {StoreError} With `"unknown-comment-id"` if `id` does not exist.
 */
export async function reopenComment(
	storeFile: string,
	id: number,
): Promise<ReviewComment> {
	const store = await readComments(storeFile);
	const index = store.comments.findIndex((comment) => comment.id === id);
	const existing = store.comments[index];
	if (index === -1 || existing === undefined) {
		throw new StoreError(
			"unknown-comment-id",
			`Comment #${id} does not exist.`,
		);
	}

	if (existing.status === "open") {
		return existing;
	}

	const updated: ReviewComment = { ...existing, status: "open" };
	const comments = [...store.comments];
	comments[index] = updated;
	await writeComments(storeFile, {
		version: store.version,
		nextId: store.nextId,
		comments,
	});

	return updated;
}

/**
 * Removes all Comments, or only `"resolved"` Comments when `resolvedOnly` is true.
 *
 * Resets `nextId` to `1` whenever the remaining list becomes empty. Avoids writing when no
 * Comments are removed and `nextId` is already `1`.
 * Side effects: Reads `storeFile`, and writes atomically when state changes.
 *
 * @param storeFile - Absolute path to `<git-dir>/lcr/comments.json`.
 * @param options - Set `resolvedOnly: true` to keep Open Comments.
 * @returns Number of Comments removed.
 */
export async function clearComments(
	storeFile: string,
	options?: { readonly resolvedOnly?: boolean },
): Promise<number> {
	const resolvedOnly = options?.resolvedOnly ?? false;
	const store = await readComments(storeFile);
	const remaining = resolvedOnly
		? store.comments.filter((comment) => comment.status !== "resolved")
		: [];
	const removedCount = store.comments.length - remaining.length;
	const nextId = remaining.length === 0 ? 1 : store.nextId;

	if (removedCount === 0 && nextId === store.nextId) {
		return 0;
	}

	await writeComments(storeFile, {
		version: store.version,
		nextId,
		comments: remaining,
	});

	return removedCount;
}
