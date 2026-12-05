import { execFile } from "node:child_process";
import { access, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
	LATEST_SCHEMA_VERSION,
	openStore,
	StoreError,
} from "../../src/server/storage/index.js";

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const STORAGE_INDEX_PATH = path.join(REPO_ROOT, "src/server/storage/index.ts");

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
	const dir = await mkdtemp(path.join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir !== undefined) {
			await rm(dir, { recursive: true, force: true });
		}
	}
});

describe("storage [integration]", () => {
	it("creates a 0700 data directory, initializes the latest schema, and reopens idempotently", async () => {
		// Setup: point openStore at a non-existent nested data directory path.
		// Expect: directory is created with mode 0700, PRAGMAs and latest schema version are applied,
		//   and reopening the same directory is a no-op that preserves committed rows.
		const parentDir = await makeTempDir("lcr-storage-open-");
		const dataDir = path.join(parentDir, "nested", "workspace-data");

		const firstStore = await openStore(dataDir);
		try {
			const dirStats = await stat(dataDir);
			expect(dirStats.mode & 0o777).toBe(0o700);

			firstStore.transaction((tx) => {
				tx.createReview({
					id: "rev-1",
					baseSha: "1111111111111111111111111111111111111111",
					startedAt: 1000,
				});
			});
		} finally {
			firstStore.close();
		}

		// Probe the persisted SQLite file directly to verify on-disk PRAGMAs and initial sequence row,
		// which are critical durability invariants not exposed directly on the Store API.
		const { DatabaseSync } = await import("node:sqlite");
		const probeDb = new DatabaseSync(path.join(dataDir, "lcr.db"));
		try {
			expect(probeDb.prepare("PRAGMA user_version").get()).toEqual(
				expect.objectContaining({ user_version: LATEST_SCHEMA_VERSION }),
			);
			expect(probeDb.prepare("PRAGMA journal_mode").get()).toEqual(
				expect.objectContaining({ journal_mode: "wal" }),
			);
			expect(probeDb.prepare("PRAGMA synchronous").get()).toEqual(
				expect.objectContaining({ synchronous: 2 }),
			);
			expect(probeDb.prepare("PRAGMA foreign_keys").get()).toEqual(
				expect.objectContaining({ foreign_keys: 1 }),
			);
			expect(
				probeDb
					.prepare("SELECT next_value FROM sequences WHERE name = 'thread_id'")
					.get(),
			).toEqual(expect.objectContaining({ next_value: 1 }));
		} finally {
			probeDb.close();
		}

		const reopenedStore = await openStore(dataDir);
		try {
			expect(reopenedStore.getActiveReview()).toEqual({
				id: "rev-1",
				baseSha: "1111111111111111111111111111111111111111",
				startedAt: 1000,
				completedAt: null,
			});
		} finally {
			reopenedStore.close();
		}
	});

	it("rejects opening a database whose PRAGMA user_version is newer than supported", async () => {
		// Setup: initialize a database, then directly bump PRAGMA user_version above LATEST_SCHEMA_VERSION
		//   to simulate a database written by a newer version of lcr.
		// Expect: openStore rejects with StoreError{code: "db-too-new"} containing "upgrade lcr".
		const dataDir = await makeTempDir("lcr-storage-too-new-");
		const store = await openStore(dataDir);
		store.close();

		const { DatabaseSync } = await import("node:sqlite");
		const dbPath = path.join(dataDir, "lcr.db");
		const probeDb = new DatabaseSync(dbPath);
		try {
			probeDb.exec(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION + 1};`);
		} finally {
			probeDb.close();
		}

		let caught: unknown;
		try {
			await openStore(dataDir);
		} catch (error) {
			caught = error;
		}

		expect(caught).toBeInstanceOf(StoreError);
		expect((caught as StoreError).code).toBe("db-too-new");
		expect((caught as StoreError).message.toLowerCase()).toContain(
			"upgrade lcr",
		);
	});

	it("rolls back all writes and sequence advances when transaction throws or receives an async callback", async () => {
		// Setup: open an empty Store and perform writes inside transaction() that throw synchronously,
		//   throw inside a nested savepoint, or return a Promise.
		// Expect: thrown errors roll back every mutation (including nextThreadId), async callbacks fail
		//   with StoreError{code: "transaction-failed"}, and escaped tx handles cannot write outside transaction().
		const dataDir = await makeTempDir("lcr-storage-tx-");
		const store = await openStore(dataDir);
		try {
			expect(() =>
				store.transaction((tx) => {
					tx.createReview({
						id: "rev-rollback",
						baseSha: "base-sha",
						startedAt: 100,
					});
					const id = tx.nextThreadId();
					tx.createThread({
						id,
						reviewId: "rev-rollback",
						kind: "workspace",
					});
					tx.createComment({
						id: "c-rollback",
						threadId: id,
						role: "reviewer",
						label: null,
						body: "should vanish",
						state: "draft",
						submissionId: null,
						createdAt: 100,
					});
					throw new Error("boom");
				}),
			).toThrow("boom");

			expect(store.getActiveReview()).toBeNull();
			expect(store.listReviews()).toEqual([]);
			expect(store.getThread(1)).toBeNull();
			expect(store.getComment("c-rollback")).toBeNull();

			// Verify nested savepoint rollback leaves the outer transaction intact and does not skip thread id 1.
			const committed = store.transaction((outer) => {
				outer.createReview({
					id: "rev-outer",
					baseSha: "base-sha",
					startedAt: 200,
				});
				expect(() =>
					store.transaction((inner) => {
						const wasted = inner.nextThreadId();
						inner.createThread({
							id: wasted,
							reviewId: "rev-outer",
							kind: "workspace",
						});
						throw new Error("inner-boom");
					}),
				).toThrow("inner-boom");

				const actualId = outer.nextThreadId();
				outer.createThread({
					id: actualId,
					reviewId: "rev-outer",
					kind: "workspace",
				});
				return actualId;
			});

			expect(committed).toBe(1);
			expect(store.listThreads("rev-outer")).toHaveLength(1);

			// Verify async callbacks are rejected and rolled back.
			let asyncErr: unknown;
			try {
				await store.transaction(async (tx) => {
					tx.createThread({
						id: 99,
						reviewId: "rev-outer",
						kind: "workspace",
					});
				});
			} catch (error) {
				asyncErr = error;
			}
			expect(asyncErr).toBeInstanceOf(StoreError);
			expect((asyncErr as StoreError).code).toBe("transaction-failed");
			expect(store.getThread(99)).toBeNull();

			// Verify an escaped StoreTx handle rejects outside its transaction.
			const escapedTx = store.transaction((tx) => tx);
			expect(() => escapedTx.nextThreadId()).toThrow(StoreError);
		} finally {
			store.close();
		}
	});

	it("persists reviews, line and workspace threads, comments, positions, and submissions across close and reopen", async () => {
		// Setup: write a full Review graph (Line Thread with relocations and pendingStatus, Workspace Thread,
		//   Submission, Draft and submitted Comments, and an Author Comment) and close the Store.
		// Expect: double close() is safe, and reopening the Store restores every record with plain object prototypes.
		const dataDir = await makeTempDir("lcr-storage-durable-");
		const store1 = await openStore(dataDir);

		store1.transaction((tx) => {
			tx.createReview({
				id: "rev-durable",
				baseSha: "deadbeef",
				startedAt: 1000,
			});

			const lineId = tx.nextThreadId();
			tx.createThread({
				id: lineId,
				reviewId: "rev-durable",
				kind: "line",
				path: "src/app.ts",
				basePath: "src/legacy.ts",
				side: "work",
				start: 10,
				end: 12,
				snapshot: ["const a = 1;", "const b = 2;", "const c = 3;"],
				contextBefore: [],
				contextAfter: [""],
			});
			tx.setPositions([
				{
					threadId: lineId,
					curPath: "src/app-renamed.ts",
					curStart: 14,
					curEnd: 16,
					outdated: false,
				},
			]);

			const wsId = tx.nextThreadId();
			tx.createThread({
				id: wsId,
				reviewId: "rev-durable",
				kind: "workspace",
			});

			tx.createComment({
				id: "c-initial",
				threadId: lineId,
				role: "reviewer",
				label: null,
				body: "Initial feedback",
				state: "draft",
				submissionId: null,
				createdAt: 1010,
			});
			tx.createSubmission({
				id: "sub-1",
				reviewId: "rev-durable",
				submittedAt: 1020,
			});
			tx.submitComments(["c-initial"], "sub-1");
			tx.setPendingStatus(lineId, "resolve");

			tx.createComment({
				id: "c-author",
				threadId: lineId,
				role: "author",
				label: "claude-code",
				body: "Addressed in refactor",
				state: "submitted",
				submissionId: null,
				createdAt: 1030,
			});
			tx.createComment({
				id: "c-draft-followup",
				threadId: wsId,
				role: "reviewer",
				label: null,
				body: "Check error handling",
				state: "draft",
				submissionId: null,
				createdAt: 1040,
			});
		});

		store1.close();
		store1.close();

		const store2 = await openStore(dataDir);
		try {
			const activeReview = store2.getActiveReview();
			expect(activeReview).toEqual({
				id: "rev-durable",
				baseSha: "deadbeef",
				startedAt: 1000,
				completedAt: null,
			});
			expect(Object.getPrototypeOf(activeReview)).toBe(Object.prototype);

			const threads = store2.listThreads("rev-durable");
			expect(threads).toEqual([
				{
					id: 1,
					reviewId: "rev-durable",
					kind: "line",
					path: "src/app.ts",
					basePath: "src/legacy.ts",
					side: "work",
					start: 10,
					end: 12,
					snapshot: ["const a = 1;", "const b = 2;", "const c = 3;"],
					contextBefore: [],
					contextAfter: [""],
					curPath: "src/app-renamed.ts",
					curStart: 14,
					curEnd: 16,
					outdated: false,
					status: "open",
					resolvedByRole: null,
					resolvedByLabel: null,
					resolvedAt: null,
					reopenedAt: null,
					pendingStatus: "resolve",
				},
				{
					id: 2,
					reviewId: "rev-durable",
					kind: "workspace",
					status: "open",
					resolvedByRole: null,
					resolvedByLabel: null,
					resolvedAt: null,
					reopenedAt: null,
					pendingStatus: null,
				},
			]);

			expect(store2.listCommentsByThread(1)).toEqual([
				{
					id: "c-initial",
					threadId: 1,
					role: "reviewer",
					label: null,
					body: "Initial feedback",
					state: "submitted",
					submissionId: "sub-1",
					createdAt: 1010,
					updatedAt: 1010,
				},
				{
					id: "c-author",
					threadId: 1,
					role: "author",
					label: "claude-code",
					body: "Addressed in refactor",
					state: "submitted",
					submissionId: null,
					createdAt: 1030,
					updatedAt: 1030,
				},
			]);
			expect(store2.listCommentsByReview("rev-durable")).toHaveLength(3);
			expect(store2.getSubmission("sub-1")).toEqual({
				id: "sub-1",
				reviewId: "rev-durable",
				submittedAt: 1020,
			});
			expect(store2.listSubmissions("rev-durable")).toHaveLength(1);
		} finally {
			store2.close();
		}
	});

	it("keeps monotonic thread ids across completed reviews and thread deletions while enforcing one active review", async () => {
		// Setup: create Review 1 with two Threads, complete it, start Review 2, delete a Draft Thread,
		//   and attempt to start a concurrent active Review.
		// Expect: thread ids strictly increase (1, 2, 3, 4, 5) with no reuse, and a second active Review fails.
		const dataDir = await makeTempDir("lcr-storage-seq-");
		const store = await openStore(dataDir);
		try {
			const ids = store.transaction((tx) => {
				tx.createReview({ id: "rev-1", baseSha: "base-1", startedAt: 100 });
				const t1 = tx.nextThreadId();
				const t2 = tx.nextThreadId();
				tx.createThread({ id: t1, reviewId: "rev-1", kind: "workspace" });
				tx.createThread({ id: t2, reviewId: "rev-1", kind: "workspace" });
				expect(tx.completeReview("rev-1", 200)).toBe(true);
				expect(tx.completeReview("rev-1", 250)).toBe(false);
				expect(tx.getActiveReview()).toBeNull();

				tx.createReview({ id: "rev-2", baseSha: "base-2", startedAt: 300 });
				const t3 = tx.nextThreadId();
				const t4 = tx.nextThreadId();
				tx.createThread({ id: t3, reviewId: "rev-2", kind: "workspace" });
				tx.createThread({ id: t4, reviewId: "rev-2", kind: "workspace" });
				expect(tx.deleteThread(t4)).toBe(true);
				const t5 = tx.nextThreadId();
				tx.createThread({ id: t5, reviewId: "rev-2", kind: "workspace" });
				return [t1, t2, t3, t4, t5];
			});

			expect(ids).toEqual([1, 2, 3, 4, 5]);
			expect(store.listReviews().map((r) => r.id)).toEqual(["rev-1", "rev-2"]);
			expect(store.getActiveReview()?.id).toBe("rev-2");

			expect(() =>
				store.transaction((tx) => {
					tx.createReview({ id: "rev-3", baseSha: "base-3", startedAt: 400 });
				}),
			).toThrow(StoreError);
		} finally {
			store.close();
		}
	});

	it("orders comments by effective submission time and handles edits, status transitions, positions, and deletes", async () => {
		// Setup: write a Draft created before an Author Comment that gets submitted after that Author Comment,
		//   plus another Draft, status resolve/reopen transitions, position updates, and deletions.
		// Expect: effective submission ordering places the Author Comment first, followed by newly submitted
		//   Reviewer Comments, then unsubmitted Drafts; status & delete methods behave as documented.
		const dataDir = await makeTempDir("lcr-storage-crud-");
		const store = await openStore(dataDir);
		try {
			store.transaction((tx) => {
				tx.createReview({ id: "rev-1", baseSha: "base-1", startedAt: 100 });
				const wsId = tx.nextThreadId();
				const lineId = tx.nextThreadId();
				tx.createThread({ id: wsId, reviewId: "rev-1", kind: "workspace" });
				tx.createThread({
					id: lineId,
					reviewId: "rev-1",
					kind: "line",
					path: "a.ts",
					basePath: null,
					side: "work",
					start: 1,
					end: 1,
					snapshot: ["line 1"],
					contextBefore: [],
					contextAfter: [],
				});

				// Draft written at t=100, edited at t=150, submitted later at t=400.
				tx.createComment({
					id: "d-early",
					threadId: wsId,
					role: "reviewer",
					label: null,
					body: "initial draft",
					state: "draft",
					submissionId: null,
					createdAt: 100,
				});
				expect(tx.updateCommentBody("d-early", "edited draft", 150)).toBe(true);

				// Author comment submitted immediately at t=200.
				tx.createComment({
					id: "a-mid",
					threadId: wsId,
					role: "author",
					label: "codex",
					body: "author reply",
					state: "submitted",
					submissionId: null,
					createdAt: 200,
				});

				// Second draft written at t=300 and submitted alongside d-early at t=400.
				tx.createComment({
					id: "d-late",
					threadId: wsId,
					role: "reviewer",
					label: null,
					body: "second draft",
					state: "draft",
					submissionId: null,
					createdAt: 300,
				});

				tx.createSubmission({
					id: "sub-1",
					reviewId: "rev-1",
					submittedAt: 400,
				});
				expect(tx.submitComments(["d-early", "a-mid", "d-late"], "sub-1")).toBe(
					2,
				);

				// Remaining draft written at t=500.
				tx.createComment({
					id: "d-unsubmitted",
					threadId: wsId,
					role: "reviewer",
					label: null,
					body: "still draft",
					state: "draft",
					submissionId: null,
					createdAt: 500,
				});

				expect(
					tx.updateThreadStatus({
						threadId: wsId,
						status: "resolved",
						resolvedByRole: "author",
						resolvedByLabel: "codex",
						resolvedAt: 600,
					}),
				).toBe(true);
				expect(tx.getThread(wsId)).toMatchObject({
					status: "resolved",
					resolvedByRole: "author",
					resolvedByLabel: "codex",
					resolvedAt: 600,
				});

				expect(
					tx.updateThreadStatus({
						threadId: wsId,
						status: "open",
						reopenedAt: 700,
					}),
				).toBe(true);
				expect(tx.getThread(wsId)).toMatchObject({
					status: "open",
					resolvedByRole: null,
					resolvedByLabel: null,
					resolvedAt: null,
					reopenedAt: 700,
				});

				// Workspace Thread id in setPositions is ignored while Line Thread position updates.
				tx.setPositions([
					{
						threadId: wsId,
						curPath: "ignored.ts",
						curStart: 99,
						curEnd: 99,
						outdated: true,
					},
					{
						threadId: lineId,
						curPath: "a.ts",
						curStart: 5,
						curEnd: 5,
						outdated: true,
					},
				]);
				expect(tx.getThread(lineId)).toMatchObject({
					curStart: 5,
					curEnd: 5,
					outdated: true,
				});
			});

			expect(
				store.listCommentsByThread(1).map((comment) => comment.id),
			).toEqual(["a-mid", "d-early", "d-late", "d-unsubmitted"]);
			expect(
				store.listCommentsByReview("rev-1").map((comment) => comment.id),
			).toEqual(["a-mid", "d-early", "d-late", "d-unsubmitted"]);

			store.transaction((tx) => {
				expect(tx.deleteComment("d-unsubmitted")).toBe(true);
				expect(tx.getComment("d-unsubmitted")).toBeNull();
				expect(tx.deleteReview("rev-1")).toBe(true);
				expect(tx.getActiveReview()).toBeNull();
				expect(tx.listThreads("rev-1")).toEqual([]);
			});
		} finally {
			store.close();
		}
	});

	it("emits no ExperimentalWarning on stderr when bundled and executed under Node", async () => {
		// Setup: bundle a small Node script importing openStore from src/server/storage/index.ts,
		//   run it under Node against a fresh data directory, and also emit an unrelated warning.
		// Expect: Node exits 0, stderr has no ExperimentalWarning, unrelated warnings still appear,
		//   and lcr.db is created inside the target data directory.
		const workDir = await makeTempDir("lcr-storage-node-");
		const entryPath = path.join(workDir, "entry.ts");
		const bundlePath = path.join(workDir, "bundle.mjs");
		const dataDir = path.join(workDir, "data");

		await writeFile(
			entryPath,
			`
import { openStore } from ${JSON.stringify(STORAGE_INDEX_PATH)};

const dataDir = process.argv[2];
if (!dataDir) {
	throw new Error("missing dataDir arg");
}
const store = await openStore(dataDir);
store.transaction((tx) => {
	tx.createReview({ id: "rev-node", baseSha: "abc", startedAt: 1 });
});
store.close();
process.emitWarning("other custom warning", "CustomWarning");
`,
		);

		await execFileAsync("bun", [
			"build",
			entryPath,
			"--target=node",
			"--format=esm",
			"--outfile",
			bundlePath,
		]);

		const { stderr } = await execFileAsync(process.execPath, [
			bundlePath,
			dataDir,
		]);
		expect(stderr).not.toContain("ExperimentalWarning");
		expect(stderr).toContain("CustomWarning: other custom warning");
		await expect(access(path.join(dataDir, "lcr.db"))).resolves.toBeUndefined();
	});
});
