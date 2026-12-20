import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { StoreError } from "./schema.js";

/** Subdirectory under `<git-dir>` reserved for `lcr` storage. */
const LCR_DIR_NAME = "lcr";

/** Filename of the shared comment store inside `<git-dir>/lcr/`. */
const STORE_FILE_NAME = "comments.json";

const execFileAsync = promisify(execFile);

/**
 * Resolved filesystem paths for a single git Workspace.
 */
export type WorkspacePaths = {
	/** Absolute path to the repository working-tree root (`--show-toplevel`). */
	readonly repoRoot: string;
	/** Absolute path to the repository or linked worktree git directory (`--git-dir`). */
	readonly gitDir: string;
	/** Absolute path to `<git-dir>/lcr`. */
	readonly lcrDir: string;
	/** Absolute path to `<git-dir>/lcr/comments.json`. */
	readonly storeFile: string;
};

/**
 * Resolves the git Workspace paths for `cwd` using a read-only `git rev-parse` call.
 *
 * Precondition: `cwd` must be inside a non-bare git working tree (or linked worktree).
 * Side effects: Spawns `git rev-parse --git-dir --show-toplevel` with `GIT_OPTIONAL_LOCKS=0`.
 *
 * @param cwd - Directory from which to discover the enclosing git Workspace.
 * @returns Resolved `repoRoot`, `gitDir`, `lcrDir`, and `storeFile` paths.
 * @throws {StoreError} With code `"not-git-repo"` if `cwd` is outside a git working tree or git fails.
 */
export async function resolveWorkspace(cwd: string): Promise<WorkspacePaths> {
	let stdout: string;
	try {
		const result = await execFileAsync(
			"git",
			["rev-parse", "--git-dir", "--show-toplevel"],
			{
				cwd,
				env: {
					...process.env,
					GIT_OPTIONAL_LOCKS: "0",
				},
				encoding: "utf8",
			},
		);
		stdout = result.stdout;
	} catch (error) {
		throw new StoreError(
			"not-git-repo",
			`Not inside a git working tree (checked "${cwd}").`,
			{ cause: error },
		);
	}

	const lines = stdout
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
	const rawGitDir = lines[0];
	const rawRepoRoot = lines[1];

	// Bare repositories omit a valid working-tree path; reject incomplete output.
	if (rawGitDir === undefined || rawRepoRoot === undefined) {
		throw new StoreError(
			"not-git-repo",
			`Could not determine git directory and working tree root for "${cwd}".`,
		);
	}

	const gitDir = path.resolve(cwd, rawGitDir);
	const repoRoot = path.resolve(cwd, rawRepoRoot);
	const lcrDir = path.join(gitDir, LCR_DIR_NAME);
	const storeFile = path.join(lcrDir, STORE_FILE_NAME);

	return { repoRoot, gitDir, lcrDir, storeFile };
}
