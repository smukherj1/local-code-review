import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	createGitVcs,
	resolveWorkspace,
} from "../../src/server/io/vcs/index.js";
import {
	createEventBus,
	createReviewService,
	ServiceError,
} from "../../src/server/services/index.js";
import {
	openStore,
	type Store,
	StoreError,
} from "../../src/server/storage/index.js";
import type { UiEvent } from "../../src/shared/index.js";
import {
	assertRepoUntouched,
	makeRepo,
	type RepoHandle,
} from "../helpers/git-repo.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
	while (cleanups.length > 0) {
		const fn = cleanups.pop();
		if (fn !== undefined) {
			await fn();
		}
	}
});

/**
 * Sets up a real git repo, real SQLite Store, real Git Vcs, EventBus, and ReviewService.
 */
async function setupServiceFixture(options?: {
	readonly extraCommit?: boolean;
}) {
	const repo = await makeRepo({
		commits: [
			{
				message: "initial",
				files: { "src/a.ts": "line 1\nline 2\nline 3\n" },
			},
			...(options?.extraCommit
				? [
						{
							message: "second",
							files: { "src/a.ts": "line 1\nline 2 updated\nline 3\n" },
						},
					]
				: []),
		],
		files: {
			"src/a.ts": "line 1\nline 2 working\nline 3\n",
		},
	});
	cleanups.push(() => repo.cleanup());

	const dataDir = await mkdtemp(path.join(tmpdir(), "lcr-svc-data-"));
	cleanups.push(() => rm(dataDir, { recursive: true, force: true }));

	const workspace = await resolveWorkspace(repo.dir);
	const store = await openStore(dataDir);
	cleanups.push(async () => {
		store.close();
	});

	const vcs = await createGitVcs(workspace, dataDir);
	const bus = createEventBus();
	const events: UiEvent[] = [];
	bus.subscribe((event) => events.push(event));

	const service = createReviewService({ store, vcs, bus });
	return { repo, dataDir, store, vcs, bus, events, service };
}

/**
 * Resolves a git ref (such as `HEAD` or `HEAD~1`) to its full SHA in `repo`.
 */
async function revParse(repo: RepoHandle, ref: string): Promise<string> {
	return (await repo.git(["rev-parse", ref])).trim();
}

describe("ReviewService [integration]", () => {
	it("pins the browser-supplied base on the first Line Thread and transitions waitingOn on Submit", async () => {
		// Setup: repo with two commits and working-tree changes; browser sends the first commit
		// (HEAD~1) as `base` to prove the Review pins the browser's base rather than current HEAD.
		// Expect: Review starts pinned to HEAD~1, `author.pending()` reports `nothing-submitted`
		// before Submit, and after Submit the Thread waits on `"author"` and appears in `pending()`.
		const { repo, service } = await setupServiceFixture({ extraCommit: true });
		const olderBase = await revParse(repo, "HEAD~1");
		const currentHead = await revParse(repo, "HEAD");
		expect(olderBase).not.toBe(currentHead);

		await assertRepoUntouched(repo, async () => {
			expect(await service.author.pending()).toEqual({
				kind: "empty",
				reason: "no-active-review",
			});

			const thread = await service.reviewer.createThread({
				kind: "line",
				base: olderBase,
				path: "src/a.ts",
				basePath: "src/a.ts",
				side: "work",
				start: 2,
				end: 2,
				snapshot: ["line 2 working"],
				contextBefore: ["line 1"],
				contextAfter: ["line 3"],
				body: "Please clarify line 2.",
			});

			expect(thread.id).toBe(1);
			expect(thread.waitingOn).toBeNull();

			const stateBefore = service.reviewer.getState();
			expect(stateBefore.review?.baseSha).toBe(olderBase);
			expect(stateBefore.threads).toHaveLength(1);
			expect(stateBefore.waitingOnReviewer).toBe(0);

			expect(await service.author.pending()).toEqual({
				kind: "empty",
				reason: "nothing-submitted",
			});

			const diff = await service.reviewer.getDiff();
			expect(diff.base).toBe(olderBase);
			expect(diff.positions["1"]).toEqual({
				path: "src/a.ts",
				start: 2,
				end: 2,
				outdated: false,
			});

			const submitResult = service.reviewer.submit();
			expect(submitResult.submitted).toBe(1);
			expect(submitResult.statusChanges).toEqual({ applied: 0, skipped: 0 });

			const stateAfter = service.reviewer.getState();
			expect(stateAfter.threads[0]?.waitingOn).toBe("author");
			const pendingAfter = await service.author.pending();
			expect(pendingAfter.kind).toBe("items");
			if (pendingAfter.kind === "items") {
				expect(pendingAfter.threads.map((item) => item.id)).toEqual([
					thread.id,
				]);
			}
		});
	});

	it("discards a never-submitted Review when its only Draft Thread is deleted, then pins current HEAD", async () => {
		// Setup: start a Review on commit 1, delete its only Draft Comment (which discards the Review),
		// then make a new commit and start a new Workspace Thread without specifying a base.
		// Expect: deletion returns `discard-review`, Review becomes null, and the next Thread pins
		// the new HEAD commit SHA.
		const { repo, service } = await setupServiceFixture();
		const firstHead = await revParse(repo, "HEAD");

		const thread1 = await assertRepoUntouched(repo, () =>
			service.reviewer.createThread({
				kind: "line",
				base: firstHead,
				path: "src/a.ts",
				side: "work",
				start: 1,
				end: 1,
				snapshot: ["line 1"],
				contextBefore: [],
				contextAfter: ["line 2 working"],
				body: "Temporary note",
			}),
		);

		const openingCommentId = thread1.comments[0]?.id;
		expect(openingCommentId).toBeDefined();

		const deletion = service.reviewer.deleteComment(openingCommentId as string);
		expect(deletion).toEqual({
			action: "discard-review",
			threadId: thread1.id,
		});
		expect(service.reviewer.getState().review).toBeNull();

		// Advance HEAD with a new commit, then start a new Review and verify it pins the new HEAD.
		await repo.writeFile("src/b.ts", "new file\n");
		await repo.git(["add", "-A"]);
		await repo.git(["commit", "-m", "advance head"]);
		const secondHead = await revParse(repo, "HEAD");
		expect(secondHead).not.toBe(firstHead);

		await assertRepoUntouched(repo, async () => {
			const thread2 = await service.reviewer.createThread({
				kind: "workspace",
				body: "Overall feedback",
			});
			expect(thread2.id).toBe(2);
			expect(service.reviewer.getState().review?.baseSha).toBe(secondHead);
		});
	});

	it("rejects creating the first Thread with a nonexistent base SHA and starts no Review", async () => {
		// Setup: real git repo with no active Review; attempt to create a Line Thread with a bogus SHA.
		// Expect: rejects with `ServiceError("base-missing")` and leaves no active Review in the Store.
		const { repo, service, events } = await setupServiceFixture();
		const bogusBase = "0".repeat(40);

		await assertRepoUntouched(repo, async () => {
			await expect(
				service.reviewer.createThread({
					kind: "line",
					base: bogusBase,
					path: "src/a.ts",
					side: "work",
					start: 1,
					end: 1,
					snapshot: ["line 1"],
					contextBefore: [],
					contextAfter: [],
					body: "Should fail",
				}),
			).rejects.toSatisfy(
				(error: unknown) =>
					error instanceof ServiceError && error.code === "base-missing",
			);

			expect(service.reviewer.getState().review).toBeNull();
			expect(events).toEqual([]);
		});
	});

	it("publishes nothing on the EventBus when the Store transaction commit throws", async () => {
		// Setup: wrap a real Store so `transaction()` runs the callback and then throws a commit failure.
		// Expect: `createThread` rejects with the commit error and zero events are published (C7).
		const { repo, store, vcs } = await setupServiceFixture();
		const head = await revParse(repo, "HEAD");
		const bus = createEventBus();
		const published: UiEvent[] = [];
		bus.subscribe((event) => published.push(event));

		const failingStore: Store = {
			...store,
			transaction<T>(fn: Parameters<Store["transaction"]>[0]): T {
				store.transaction((tx) => {
					fn(tx);
					throw new StoreError("transaction-failed", "Simulated commit error.");
				});
				throw new Error("unreachable");
			},
		};

		const service = createReviewService({ store: failingStore, vcs, bus });

		await assertRepoUntouched(repo, async () => {
			await expect(
				service.reviewer.createThread({
					kind: "line",
					base: head,
					path: "src/a.ts",
					side: "work",
					start: 1,
					end: 1,
					snapshot: ["line 1"],
					contextBefore: [],
					contextAfter: [],
					body: "Will roll back",
				}),
			).rejects.toThrow("Simulated commit error.");

			expect(published).toEqual([]);
			expect(store.getActiveReview()).toBeNull();
		});
	});
});
