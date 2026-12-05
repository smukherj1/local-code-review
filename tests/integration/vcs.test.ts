import {
	access,
	chmod,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	realpath,
	rm,
	stat,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	createGitVcs,
	resolveWorkspace,
	VcsError,
} from "../../src/server/io/vcs/index.js";
import {
	assertRepoUntouched,
	makeRepo,
	type RepoHandle,
} from "../helpers/git-repo.js";

/** Well-known git SHA-1 empty tree object id (used as Base in an empty repo). */
const EMPTY_SHA1_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

const repos: RepoHandle[] = [];
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
	const dir = await mkdtemp(path.join(tmpdir(), prefix));
	tempDirs.push(dir);
	return realpath(dir);
}

async function trackRepo(repo: RepoHandle): Promise<RepoHandle> {
	repos.push(repo);
	return repo;
}

afterEach(async () => {
	while (repos.length > 0) {
		const repo = repos.pop();
		if (repo !== undefined) {
			await repo.cleanup();
		}
	}
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir !== undefined) {
			await rm(dir, { recursive: true, force: true });
		}
	}
});

describe("vcs [integration]", () => {
	it("includes staged, unstaged, untracked, and renamed changes while excluding ignored files without touching the repo", async () => {
		// Setup: initialize a committed repo with .gitignore, staged.ts, unstaged.ts, and before.ts,
		//   then create a staged edit, an unstaged edit, a renamed file, an untracked file, and an ignored file.
		// Expect: sync lists the changed/renamed/untracked paths and excludes ignored files; listFiles and
		//   readFile reflect the snapshot; assertRepoUntouched verifies .git state is byte-for-byte unchanged.
		const repo = await trackRepo(
			await makeRepo({
				commits: [
					{
						message: "initial",
						files: {
							".gitignore": "ignored.log\nbuild/\n",
							"staged.ts": "export const staged = 1;\n",
							"unstaged.ts": "export const unstaged = 1;\n",
							"before.ts": "line 1\nline 2\nline 3\nline 4\nline 5\n",
						},
					},
				],
			}),
		);

		await repo.writeFile("staged.ts", "export const staged = 2;\n");
		await repo.git(["add", "staged.ts"]);
		await repo.writeFile("unstaged.ts", "export const unstaged = 2;\n");
		await repo.writeFile("untracked.ts", "export const added = true;\n");
		await repo.git(["mv", "before.ts", "after.ts"]);
		await repo.writeFile("ignored.log", "ignore me\n");
		await repo.writeFile("build/output.js", "ignored dir\n");

		const dataDir = await makeTempDir("lcr-vcs-data-");

		await assertRepoUntouched(repo, async () => {
			const workspace = await resolveWorkspace(repo.dir);
			const vcs = await createGitVcs(workspace, dataDir);
			const base = await vcs.currentBase();
			const diff = await vcs.sync(base);

			expect(diff.base).toBe(base);
			expect(diff.conflicts).toEqual([]);
			expect(diff.diff.kind).toBe("ok");
			if (diff.diff.kind !== "ok") {
				throw new Error("Expected ok diff.");
			}
			expect(diff.diff.files.map((file) => file.path).sort()).toEqual([
				"after.ts",
				"staged.ts",
				"unstaged.ts",
				"untracked.ts",
			]);
			expect(diff.renames.get("before.ts")).toBe("after.ts");

			const renamed = diff.diff.files.find((file) => file.path === "after.ts");
			expect(renamed).toMatchObject({
				path: "after.ts",
				oldPath: "before.ts",
				status: "renamed",
			});

			const snapshotFiles = await vcs.listFiles(diff.snapshot);
			expect(snapshotFiles).toEqual([
				".gitignore",
				"after.ts",
				"staged.ts",
				"unstaged.ts",
				"untracked.ts",
			]);
			expect(await vcs.readFile(diff.snapshot, "ignored.log")).toEqual({
				kind: "missing",
			});
			expect(await vcs.readFile(diff.snapshot, "untracked.ts")).toEqual({
				kind: "text",
				text: "export const added = true;\n",
			});
		});
	});

	it("uses the empty tree as Base in a repo with no commits and marks every file as added", async () => {
		// Setup: initialize a repository with zero commits (first empty, then with two uncommitted files).
		// Expect: currentBase returns the empty tree SHA; sync shows no files when empty and marks every
		//   non-ignored file as "added" once created; readFile against base returns "missing".
		const repo = await trackRepo(await makeRepo());
		const dataDir = await makeTempDir("lcr-vcs-empty-");

		await assertRepoUntouched(repo, async () => {
			const workspace = await resolveWorkspace(repo.dir);
			const vcs = await createGitVcs(workspace, dataDir);
			const base = await vcs.currentBase();
			expect(base).toBe(EMPTY_SHA1_TREE);

			const emptyDiff = await vcs.sync(base);
			expect(emptyDiff.diff).toEqual({ kind: "ok", files: [] });
			expect(emptyDiff.conflicts).toEqual([]);
			expect(await vcs.listFiles(emptyDiff.snapshot)).toEqual([]);

			await repo.writeFile("hello.ts", "console.log('hello');\n");
			await repo.writeFile(".gitignore", "secret.env\n");
			await repo.writeFile("secret.env", "TOKEN=123\n");

			const populatedDiff = await vcs.sync(base);
			expect(populatedDiff.diff.kind).toBe("ok");
			if (populatedDiff.diff.kind !== "ok") {
				throw new Error("Expected ok diff.");
			}
			expect(populatedDiff.diff.files).toHaveLength(2);
			expect(populatedDiff.diff.files.map((file) => file.path).sort()).toEqual([
				".gitignore",
				"hello.ts",
			]);
			for (const file of populatedDiff.diff.files) {
				expect(file.status).toBe("added");
				expect(file.hunks.length).toBeGreaterThan(0);
			}
			expect(await vcs.readFile(base, "hello.ts")).toEqual({
				kind: "missing",
			});
		});
	});

	it("keeps snapshot file content frozen after subsequent working-tree edits and deletes (D6)", async () => {
		// Setup: commit a file, sync a snapshot, then modify that file and delete another on disk.
		// Expect: readFile(firstSnapshot, path) still returns the exact content from the time of the
		//   first sync, while a second sync captures the new working-tree state.
		const repo = await trackRepo(
			await makeRepo({
				commits: [
					{
						message: "initial",
						files: {
							"app.ts": "const version = 1;\n",
							"ephemeral.ts": "present at sync 1\n",
						},
					},
				],
			}),
		);
		const dataDir = await makeTempDir("lcr-vcs-snapshot-");

		await assertRepoUntouched(repo, async () => {
			const workspace = await resolveWorkspace(repo.dir);
			const vcs = await createGitVcs(workspace, dataDir);
			const base = await vcs.currentBase();

			await repo.writeFile("app.ts", "const version = 2;\n");
			const first = await vcs.sync(base);

			await repo.writeFile("app.ts", "const version = 3;\n");
			await repo.removeFile("ephemeral.ts");

			expect(await vcs.readFile(first.snapshot, "app.ts")).toEqual({
				kind: "text",
				text: "const version = 2;\n",
			});
			expect(await vcs.readFile(first.snapshot, "ephemeral.ts")).toEqual({
				kind: "text",
				text: "present at sync 1\n",
			});

			const second = await vcs.sync(base);
			expect(await vcs.readFile(second.snapshot, "app.ts")).toEqual({
				kind: "text",
				text: "const version = 3;\n",
			});
			expect(await vcs.readFile(second.snapshot, "ephemeral.ts")).toEqual({
				kind: "missing",
			});
			// Confirm the first snapshot remains readable even after a second sync.
			expect(await vcs.readFile(first.snapshot, "app.ts")).toEqual({
				kind: "text",
				text: "const version = 2;\n",
			});
		});
	});

	it("classifies binary files, invalid UTF-8, directories, and traversal paths cleanly in readFile", async () => {
		// Setup: create a NUL-containing binary file, an invalid UTF-8 byte sequence file, and a nested file.
		// Expect: binary and invalid UTF-8 blobs return { kind: "binary" }; directories, missing paths,
		//   parent traversals ("../..."), and absolute paths return { kind: "missing" }.
		const repo = await trackRepo(
			await makeRepo({
				commits: [
					{
						message: "base",
						files: {
							"src/main.ts": "export {};\n",
						},
					},
				],
				files: {
					"nul.bin": Buffer.from([0x61, 0x00, 0x62]),
					"invalid-utf8.bin": Buffer.from([0xff, 0xfe, 0x80, 0x0a]),
				},
			}),
		);
		const dataDir = await makeTempDir("lcr-vcs-readfile-");

		await assertRepoUntouched(repo, async () => {
			const workspace = await resolveWorkspace(repo.dir);
			const vcs = await createGitVcs(workspace, dataDir);
			const base = await vcs.currentBase();
			const diff = await vcs.sync(base);

			expect(await vcs.readFile(diff.snapshot, "nul.bin")).toEqual({
				kind: "binary",
			});
			expect(await vcs.readFile(diff.snapshot, "invalid-utf8.bin")).toEqual({
				kind: "binary",
			});
			expect(await vcs.readFile(diff.snapshot, "src")).toEqual({
				kind: "missing",
			});
			expect(await vcs.readFile(diff.snapshot, "../etc/passwd")).toEqual({
				kind: "missing",
			});
			expect(await vcs.readFile(diff.snapshot, "/etc/passwd")).toEqual({
				kind: "missing",
			});
			expect(await vcs.readFile(diff.snapshot, "does-not-exist.ts")).toEqual({
				kind: "missing",
			});
		});
	});

	it("wipes leftover objects and scratch index on createGitVcs while preserving sibling data files", async () => {
		// Setup: populate <dataDir>/objects with stale files, a stale scratch-index, and a sibling lcr.db.
		// Expect: createGitVcs wipes <dataDir>/objects (recreating it empty with mode 0700) and
		//   removes scratch-index, while leaving lcr.db intact.
		const repo = await trackRepo(
			await makeRepo({
				commits: [{ message: "init", files: { "a.txt": "a\n" } }],
			}),
		);
		const dataDir = await makeTempDir("lcr-vcs-cleanup-");
		const staleObjectDir = path.join(dataDir, "objects", "ab");
		await mkdir(staleObjectDir, { recursive: true });
		await writeFile(path.join(staleObjectDir, "stale-obj"), "garbage");
		await writeFile(path.join(dataDir, "scratch-index"), "stale-index");
		await writeFile(path.join(dataDir, "lcr.db"), "keep-db");

		await assertRepoUntouched(repo, async () => {
			const workspace = await resolveWorkspace(repo.dir);
			await createGitVcs(workspace, dataDir);

			expect(await readdir(path.join(dataDir, "objects"))).toEqual([]);
			const objectsStat = await stat(path.join(dataDir, "objects"));
			expect(objectsStat.mode & 0o777).toBe(0o700);

			await expect(
				access(path.join(dataDir, "scratch-index")),
			).rejects.toThrow();
			expect(await readFile(path.join(dataDir, "lcr.db"), "utf8")).toBe(
				"keep-db",
			);
		});
	});

	it("resolves workspace root from subdirectories and symlinks, and enforces repo/git checks", async () => {
		// Setup: create a repo with a nested subdirectory and an external symlink pointing to it;
		//   also prepare an empty non-repo directory, a fake git 2.29 binary, and a counting wrapper.
		// Expect: resolveWorkspace resolves canonical root through subdirectories/symlinks, rejects
		//   non-repos with "not-a-repo", old git with "git-too-old", missing git with "git-missing",
		//   and verifies git --version only once per PATH per process.
		const repo = await trackRepo(
			await makeRepo({
				commits: [{ message: "init", files: { "nested/deep/file.ts": "x\n" } }],
			}),
		);
		const scratch = await makeTempDir("lcr-vcs-resolve-");
		const symlinkDir = path.join(scratch, "link-to-deep");
		await symlink(path.join(repo.dir, "nested", "deep"), symlinkDir);
		const nonRepoDir = path.join(scratch, "plain-dir");
		await mkdir(nonRepoDir);

		await assertRepoUntouched(repo, async () => {
			const fromSubdir = await resolveWorkspace(
				path.join(repo.dir, "nested", "deep"),
			);
			const fromSymlink = await resolveWorkspace(symlinkDir);

			expect(fromSubdir.path).toBe(repo.dir);
			expect(fromSubdir.gitDir).toBe(repo.gitDir);
			expect(fromSubdir.commonDir).toBe(repo.gitDir);
			expect(fromSubdir.indexPath).toBe(path.join(repo.gitDir, "index"));
			expect(fromSubdir.objectsDir).toBe(path.join(repo.gitDir, "objects"));
			expect(fromSymlink).toEqual(fromSubdir);
		});

		await expect(resolveWorkspace(nonRepoDir)).rejects.toMatchObject({
			name: "VcsError",
			code: "not-a-repo",
		} satisfies Partial<VcsError>);

		const oldGitBin = path.join(scratch, "old-git-bin");
		await mkdir(oldGitBin);
		const oldGitScript = path.join(oldGitBin, "git");
		await writeFile(oldGitScript, "#!/bin/sh\necho 'git version 2.29.9'\n");
		await chmod(oldGitScript, 0o755);

		let oldGitErr: unknown;
		try {
			await resolveWorkspace(repo.dir, { ...process.env, PATH: oldGitBin });
		} catch (error) {
			oldGitErr = error;
		}
		expect(oldGitErr).toBeInstanceOf(VcsError);
		expect((oldGitErr as VcsError).code).toBe("git-too-old");
		expect((oldGitErr as VcsError).message).toContain(
			"lcr needs git ≥ 2.30 on PATH",
		);

		const emptyBin = path.join(scratch, "empty-bin");
		await mkdir(emptyBin);
		await expect(
			resolveWorkspace(repo.dir, { ...process.env, PATH: emptyBin }),
		).rejects.toMatchObject({
			name: "VcsError",
			code: "git-missing",
		} satisfies Partial<VcsError>);

		// Verify git --version runs only once per process for a given PATH.
		const realGitPath = await findRealGitPath(process.env.PATH ?? "");
		const wrapperDir = path.join(scratch, "wrapper-bin");
		await mkdir(wrapperDir);
		const counterFile = path.join(scratch, "version-count.txt");
		await writeFile(counterFile, "");
		const wrapperScript = path.join(wrapperDir, "git");
		await writeFile(
			wrapperScript,
			[
				"#!/bin/sh",
				'if [ "$1" = "--version" ]; then',
				`  echo "check" >> ${JSON.stringify(counterFile)}`,
				"fi",
				`exec ${JSON.stringify(realGitPath)} "$@"`,
				"",
			].join("\n"),
		);
		await chmod(wrapperScript, 0o755);

		const wrapperEnv = {
			...process.env,
			PATH: `${wrapperDir}:${process.env.PATH ?? ""}`,
		};
		await assertRepoUntouched(repo, async () => {
			await resolveWorkspace(repo.dir, wrapperEnv);
			await resolveWorkspace(repo.dir, wrapperEnv);
		});

		const invocations = (await readFile(counterFile, "utf8"))
			.trim()
			.split("\n")
			.filter((line) => line.length > 0);
		expect(invocations).toHaveLength(1);
	});

	it("round-trips non-ASCII paths, spaces, mode-only changes, and missing trailing newlines through real git diff", async () => {
		// Setup: commit files with spaces, non-ASCII UTF-8 names, executable-mode target, and no trailing newline,
		//   then edit them and chmod +x the script in the working tree.
		// Expect: sync produces decoded UTF-8 paths, empty hunks for the mode-only change, and noNewline flags
		//   matching real git diff output, while leaving .git untouched.
		const repo = await trackRepo(
			await makeRepo({
				commits: [
					{
						message: "initial",
						files: {
							"dir with spaces/notes.txt": "line 1\n",
							"café.txt": "old",
							"script.sh": "#!/bin/sh\necho hi\n",
						},
					},
				],
			}),
		);

		await repo.writeFile("dir with spaces/notes.txt", "line 1\nline 2\n");
		await repo.writeFile("café.txt", "new");
		await chmod(path.join(repo.dir, "script.sh"), 0o755);

		const dataDir = await makeTempDir("lcr-vcs-roundtrip-");

		await assertRepoUntouched(repo, async () => {
			const workspace = await resolveWorkspace(repo.dir);
			const vcs = await createGitVcs(workspace, dataDir);
			const base = await vcs.currentBase();
			const diff = await vcs.sync(base);

			expect(diff.diff.kind).toBe("ok");
			if (diff.diff.kind !== "ok") {
				throw new Error("Expected ok diff.");
			}
			expect(diff.diff.files).toEqual([
				{
					path: "café.txt",
					status: "modified",
					reviewable: { kind: "ok" },
					hunks: [
						{
							oldStart: 1,
							oldLines: 1,
							newStart: 1,
							newLines: 1,
							header: "",
							lines: [
								{ kind: "del", oldNo: 1, text: "old", noNewline: true },
								{ kind: "add", newNo: 1, text: "new", noNewline: true },
							],
						},
					],
				},
				{
					path: "dir with spaces/notes.txt",
					status: "modified",
					reviewable: { kind: "ok" },
					hunks: [
						{
							oldStart: 1,
							oldLines: 1,
							newStart: 1,
							newLines: 2,
							header: "",
							lines: [
								{ kind: "context", oldNo: 1, newNo: 1, text: "line 1" },
								{ kind: "add", newNo: 2, text: "line 2" },
							],
						},
					],
				},
				{
					path: "script.sh",
					status: "modified",
					reviewable: { kind: "ok" },
					hunks: [],
				},
			]);

			expect(await vcs.readFile(diff.snapshot, "café.txt")).toEqual({
				kind: "text",
				text: "new",
			});
			expect(await vcs.listFiles(diff.snapshot)).toEqual([
				"café.txt",
				"dir with spaces/notes.txt",
				"script.sh",
			]);
		});
	});
});

async function findRealGitPath(pathEnv: string): Promise<string> {
	for (const entry of pathEnv.split(path.delimiter)) {
		if (entry.length === 0) {
			continue;
		}
		const candidate = path.join(entry, "git");
		try {
			await access(candidate);
			return candidate;
		} catch {
			// Try next PATH directory.
		}
	}
	throw new Error("Could not locate git binary on PATH.");
}
