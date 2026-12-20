import { existsSync } from "node:fs";
import * as vscode from "vscode";
import {
	addComment,
	clearComments,
	deleteComment,
	editComment,
	type ReviewComment,
	readComments,
	reopenComment,
	resolveComments,
	type WorkspacePaths,
} from "../store/index.js";
import {
	classifyDocumentUri,
	resolveTargetUri,
	shouldRebindThread,
	type TargetUriDescriptor,
	toOneBasedLineRange,
	toZeroBasedLineRange,
	uriKey,
} from "./mapping.js";
import {
	type ActiveThreadSnapshot,
	computeReconcilePlan,
} from "./reconcile.js";
import { type StoreWatcher, watchStoreDir } from "./watcher.js";

/** Comment controller ID referenced in `package.json` menu `when` clauses. */
const CONTROLLER_ID = "lcr";

/** Display label shown by VS Code for this CommentController. */
const CONTROLLER_LABEL = "Local Code Review";

/** Author label displayed on Reviewer notes in VS Code threads. */
const REVIEWER_AUTHOR: vscode.CommentAuthorInformation = {
	name: "Reviewer",
};

/** Context value set on a Comment while in edit mode (matches `package.json`). */
const EDITING_CONTEXT_VALUE = "editing";

/**
 * VS Code `Comment` carrying the owning store Comment ID and last saved body.
 */
class LcrComment implements vscode.Comment {
	/** Store Comment identifier. */
	readonly commentId: number;
	/** Rendered body shown by VS Code (string or `MarkdownString`). */
	body: string | vscode.MarkdownString;
	/** Display mode (`Preview` or `Editing`). */
	mode: vscode.CommentMode;
	/** Fixed Reviewer author metadata. */
	author: vscode.CommentAuthorInformation = REVIEWER_AUTHOR;
	/** Context value gating edit/save/cancel inline actions. */
	contextValue?: string;
	/** Last persisted body text, restored on cancel edit. */
	savedBody: string;

	/**
	 * Creates a managed `LcrComment`.
	 *
	 * @param comment - Stored Comment record from `comments.json`.
	 */
	constructor(comment: ReviewComment) {
		this.commentId = comment.id;
		this.body = comment.body;
		this.savedBody = comment.body;
		this.mode = vscode.CommentMode.Preview;
		this.contextValue = undefined;
	}
}

/**
 * Runtime record pairing a VS Code `CommentThread` with its last synced store state.
 */
type ManagedThread = {
	/** Active VS Code thread instance. */
	readonly thread: vscode.CommentThread;
	/** Single Comment rendered inside `thread`. */
	readonly commentItem: LcrComment;
	/** Comparison key for `thread.uri`. */
	readonly uriKey: string;
	/** Last synced store record. */
	record: ReviewComment;
};

/**
 * Manages the VS Code `CommentController`, store synchronization, document rebinding,
 * filesystem watching, and commands for a single git Workspace.
 */
export class LcrController implements vscode.Disposable {
	private readonly workspace: WorkspacePaths;
	private readonly controller: vscode.CommentController;
	private readonly threads = new Map<number, ManagedThread>();
	private readonly disposables: vscode.Disposable[] = [];
	private readonly watcher: StoreWatcher;
	private syncChain: Promise<void> = Promise.resolve();

	/**
	 * Creates and activates the `LcrController` for `workspace`.
	 *
	 * @param workspace - Resolved git Workspace paths.
	 */
	constructor(workspace: WorkspacePaths) {
		this.workspace = workspace;
		this.controller = vscode.comments.createCommentController(
			CONTROLLER_ID,
			CONTROLLER_LABEL,
		);
		this.controller.commentingRangeProvider = {
			provideCommentingRanges: (document) =>
				this.provideCommentingRanges(document),
		};

		this.registerCommands();
		this.disposables.push(
			vscode.workspace.onDidOpenTextDocument((document) => {
				this.handleDocumentOpened(document);
			}),
		);

		this.watcher = watchStoreDir(workspace.gitDir, workspace.lcrDir, () => {
			this.requestSync();
		});
		this.requestSync();
	}

	/**
	 * Disposes all commands, event subscriptions, watchers, threads, and the CommentController.
	 */
	dispose(): void {
		this.watcher.dispose();
		for (const managed of this.threads.values()) {
			managed.thread.dispose();
		}
		this.threads.clear();
		for (const disposable of this.disposables) {
			disposable.dispose();
		}
		this.controller.dispose();
	}

	/**
	 * Returns commenting ranges covering the full document for supported `file:` and `git:` URIs.
	 */
	private provideCommentingRanges(
		document: vscode.TextDocument,
	): vscode.Range[] {
		const classification = classifyDocumentUri(
			document.uri,
			this.workspace.repoRoot,
		);
		if (classification === null || document.lineCount === 0) {
			return [];
		}
		return [new vscode.Range(0, 0, document.lineCount - 1, 0)];
	}

	/**
	 * Registers all `lcr.*` commands contributed in `package.json`.
	 */
	private registerCommands(): void {
		this.registerCommand("lcr.createComment", (reply: vscode.CommentReply) =>
			this.handleCreateComment(reply),
		);
		this.registerCommand("lcr.editComment", (comment: LcrComment) =>
			this.handleEditComment(comment),
		);
		this.registerCommand("lcr.saveComment", (comment: LcrComment) =>
			this.handleSaveComment(comment),
		);
		this.registerCommand("lcr.cancelEditComment", (comment: LcrComment) =>
			this.handleCancelEditComment(comment),
		);
		this.registerCommand("lcr.deleteComment", (comment: LcrComment) =>
			this.handleDeleteComment(comment),
		);
		this.registerCommand("lcr.resolveComment", (thread: vscode.CommentThread) =>
			this.handleResolveThread(thread),
		);
		this.registerCommand("lcr.reopenComment", (thread: vscode.CommentThread) =>
			this.handleReopenThread(thread),
		);
		this.registerCommand("lcr.clearResolved", () =>
			this.handleClearComments(true),
		);
		this.registerCommand("lcr.clearAll", () => this.handleClearComments(false));
	}

	/**
	 * Registers one VS Code command wrapped with centralized error reporting.
	 */
	private registerCommand<TArgs extends unknown[]>(
		commandId: string,
		handler: (...args: TArgs) => Promise<void> | void,
	): void {
		const disposable = vscode.commands.registerCommand(
			commandId,
			async (...args: TArgs) => {
				try {
					await handler(...args);
				} catch (error) {
					void vscode.window.showErrorMessage(
						`LCR: ${error instanceof Error ? error.message : String(error)}`,
					);
				}
			},
		);
		this.disposables.push(disposable);
	}

	/**
	 * Queues a serialized reload from `comments.json` so concurrent updates never race.
	 */
	private requestSync(): void {
		this.syncChain = this.syncChain
			.then(() => this.syncFromDisk())
			.catch((error: unknown) => {
				void vscode.window.showErrorMessage(
					`LCR: failed to load comments (${error instanceof Error ? error.message : String(error)})`,
				);
			});
	}

	/**
	 * Reads `comments.json` and reconciles active `CommentThread` instances idempotently.
	 */
	private async syncFromDisk(): Promise<void> {
		const store = await readComments(this.workspace.storeFile);
		const openUris = vscode.workspace.textDocuments.map((doc) => doc.uri);
		const desiredUriKeys = new Map<number, string>();
		const desiredUris = new Map<number, vscode.Uri>();

		for (const comment of store.comments) {
			const descriptor = resolveTargetUri(
				comment,
				this.workspace.repoRoot,
				openUris,
				(fsPath) => existsSync(fsPath),
			);
			const targetUri = descriptorToUri(descriptor);
			desiredUris.set(comment.id, targetUri);
			desiredUriKeys.set(comment.id, uriKey(targetUri));
		}

		const activeSnapshots = new Map<number, ActiveThreadSnapshot>();
		for (const [id, managed] of this.threads) {
			activeSnapshots.set(id, {
				id,
				uriKey: managed.uriKey,
				comment: managed.record,
			});
		}

		const plan = computeReconcilePlan(
			store.comments,
			desiredUriKeys,
			activeSnapshots,
		);

		for (const id of plan.remove) {
			this.disposeThread(id);
		}
		for (const comment of plan.recreate) {
			const uri = desiredUris.get(comment.id);
			if (uri !== undefined) {
				this.disposeThread(comment.id);
				this.createManagedThread(comment, uri);
			}
		}
		for (const comment of plan.update) {
			this.updateManagedThread(comment);
		}
		for (const comment of plan.create) {
			const uri = desiredUris.get(comment.id);
			if (uri !== undefined) {
				this.createManagedThread(comment, uri);
			}
		}
	}

	/**
	 * Rebinds existing threads whose path and Side match a newly opened document URI (DESIGN §5.1).
	 */
	private handleDocumentOpened(document: vscode.TextDocument): void {
		const toRebind: ManagedThread[] = [];
		for (const managed of this.threads.values()) {
			if (
				shouldRebindThread(
					managed.record,
					managed.thread.uri,
					document.uri,
					this.workspace.repoRoot,
				)
			) {
				toRebind.push(managed);
			}
		}

		for (const managed of toRebind) {
			const record = managed.record;
			this.disposeThread(record.id);
			this.createManagedThread(record, document.uri);
		}
	}

	/**
	 * Creates a new Comment from VS Code's draft reply thread and replaces it with a managed thread.
	 */
	private async handleCreateComment(reply: vscode.CommentReply): Promise<void> {
		const draftThread = reply.thread;
		const classification = classifyDocumentUri(
			draftThread.uri,
			this.workspace.repoRoot,
		);
		if (classification === null) {
			throw new Error(
				"Commenting is only supported on workspace files and diffs.",
			);
		}
		if (draftThread.range === undefined) {
			throw new Error("Line-range comments require a selected line range.");
		}

		const lineRange = toOneBasedLineRange({
			startLine: draftThread.range.start.line,
			endLine: draftThread.range.end.line,
		});
		const created = await addComment(this.workspace.storeFile, {
			path: classification.path,
			side: classification.side,
			startLine: lineRange.startLine,
			endLine: lineRange.endLine,
			body: reply.text,
		});

		const targetUri = draftThread.uri;
		draftThread.dispose();
		this.disposeThread(created.id);
		this.createManagedThread(created, targetUri);
	}

	/**
	 * Switches a Comment into inline edit mode.
	 */
	private handleEditComment(comment: LcrComment): void {
		const managed = this.threads.get(comment.commentId);
		if (managed === undefined) {
			return;
		}
		managed.commentItem.mode = vscode.CommentMode.Editing;
		managed.commentItem.contextValue = EDITING_CONTEXT_VALUE;
		managed.thread.comments = [managed.commentItem];
	}

	/**
	 * Persists inline edits for a Comment and exits edit mode.
	 */
	private async handleSaveComment(comment: LcrComment): Promise<void> {
		const nextBody =
			typeof comment.body === "string" ? comment.body : comment.body.value;
		const updated = await editComment(
			this.workspace.storeFile,
			comment.commentId,
			nextBody,
		);
		this.updateManagedThread(updated);
	}

	/**
	 * Discards unsaved inline edits and restores the last persisted body text.
	 */
	private handleCancelEditComment(comment: LcrComment): void {
		const managed = this.threads.get(comment.commentId);
		if (managed === undefined) {
			return;
		}
		managed.commentItem.body = managed.commentItem.savedBody;
		managed.commentItem.mode = vscode.CommentMode.Preview;
		managed.commentItem.contextValue = undefined;
		managed.thread.comments = [managed.commentItem];
	}

	/**
	 * Deletes a single Comment from the store and removes its thread.
	 */
	private async handleDeleteComment(comment: LcrComment): Promise<void> {
		await deleteComment(this.workspace.storeFile, comment.commentId);
		this.disposeThread(comment.commentId);
	}

	/**
	 * Marks a thread's Comment as `"resolved"` and collapses the thread.
	 */
	private async handleResolveThread(
		thread: vscode.CommentThread,
	): Promise<void> {
		const comment = firstManagedComment(thread);
		if (comment === undefined) {
			return;
		}
		const [updated] = await resolveComments(this.workspace.storeFile, [
			comment.commentId,
		]);
		if (updated !== undefined) {
			this.updateManagedThread(updated);
		}
	}

	/**
	 * Marks a thread's Comment as `"open"` and expands the thread.
	 */
	private async handleReopenThread(
		thread: vscode.CommentThread,
	): Promise<void> {
		const comment = firstManagedComment(thread);
		if (comment === undefined) {
			return;
		}
		const updated = await reopenComment(
			this.workspace.storeFile,
			comment.commentId,
		);
		this.updateManagedThread(updated);
	}

	/**
	 * Clears resolved Comments or all Comments and refreshes active threads.
	 */
	private async handleClearComments(resolvedOnly: boolean): Promise<void> {
		await clearComments(this.workspace.storeFile, { resolvedOnly });
		await this.syncFromDisk();
	}

	/**
	 * Instantiates and tracks a new single-comment `CommentThread` for `comment`.
	 */
	private createManagedThread(comment: ReviewComment, uri: vscode.Uri): void {
		const commentItem = new LcrComment(comment);
		const thread = this.controller.createCommentThread(
			uri,
			toVscodeRange(comment),
			[commentItem],
		);
		thread.canReply = false;
		applyThreadState(thread, comment);

		this.threads.set(comment.id, {
			thread,
			commentItem,
			uriKey: uriKey(uri),
			record: comment,
		});
	}

	/**
	 * Updates an existing managed thread's comment body, range, status, and preview mode.
	 */
	private updateManagedThread(comment: ReviewComment): void {
		const managed = this.threads.get(comment.id);
		if (managed === undefined) {
			return;
		}
		managed.record = comment;
		managed.commentItem.body = comment.body;
		managed.commentItem.savedBody = comment.body;
		managed.commentItem.mode = vscode.CommentMode.Preview;
		managed.commentItem.contextValue = undefined;
		managed.thread.range = toVscodeRange(comment);
		managed.thread.comments = [managed.commentItem];
		applyThreadState(managed.thread, comment);
	}

	/**
	 * Disposes and untracks the thread for `id` if present.
	 */
	private disposeThread(id: number): void {
		const managed = this.threads.get(id);
		if (managed === undefined) {
			return;
		}
		managed.thread.dispose();
		this.threads.delete(id);
	}
}

/**
 * Converts a `TargetUriDescriptor` to a VS Code `Uri`.
 */
function descriptorToUri(descriptor: TargetUriDescriptor): vscode.Uri {
	if (descriptor.scheme === "file") {
		return vscode.Uri.file(descriptor.fsPath);
	}
	return vscode.Uri.file(descriptor.fsPath).with({
		scheme: "git",
		query: descriptor.query,
	});
}

/**
 * Converts a stored Comment's 1-based inclusive line range to a VS Code `Range`.
 */
function toVscodeRange(comment: ReviewComment): vscode.Range {
	const zeroBased = toZeroBasedLineRange({
		startLine: comment.startLine,
		endLine: comment.endLine,
	});
	return new vscode.Range(zeroBased.startLine, 0, zeroBased.endLine, 0);
}

/**
 * Applies native VS Code thread status, collapse state, label, and menu context value.
 */
function applyThreadState(
	thread: vscode.CommentThread,
	comment: ReviewComment,
): void {
	const isResolved = comment.status === "resolved";
	thread.contextValue = comment.status;
	thread.state = isResolved
		? vscode.CommentThreadState.Resolved
		: vscode.CommentThreadState.Unresolved;
	thread.collapsibleState = isResolved
		? vscode.CommentThreadCollapsibleState.Collapsed
		: vscode.CommentThreadCollapsibleState.Expanded;
	thread.label =
		comment.side === "before" ? `#${comment.id} (before)` : `#${comment.id}`;
}

/**
 * Extracts the managed `LcrComment` from a thread if present.
 */
function firstManagedComment(
	thread: vscode.CommentThread,
): LcrComment | undefined {
	const first = thread.comments[0];
	return first instanceof LcrComment ? first : undefined;
}
