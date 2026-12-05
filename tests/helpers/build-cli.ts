import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Repository root, used to locate the CLI entry point. */
const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

/**
 * Path of the CLI bundle that integration tests run as a child process under Node.
 * It lives under `node_modules/.cache` so it is never packed or committed.
 */
export const TEST_CLI_PATH = path.join(
	REPO_ROOT,
	"node_modules",
	".cache",
	"lcr-test",
	"lcr.js",
);

/**
 * Vitest global setup: bundles `src/main.ts` once into `TEST_CLI_PATH` with the same
 * `bun build` flags as the real build, so real-socket tests run the CLI under Node (C2)
 * without depending on `npm run build`.
 *
 * Side effects: writes `TEST_CLI_PATH`.
 * @throws {Error} If `bun build` fails.
 */
export default async function setup(): Promise<void> {
	try {
		await execFileAsync(
			"bun",
			[
				"build",
				"src/main.ts",
				"--target=node",
				"--format=esm",
				`--outfile=${TEST_CLI_PATH}`,
			],
			{ cwd: REPO_ROOT },
		);
	} catch (error) {
		throw new Error(`Failed to bundle the CLI into ${TEST_CLI_PATH}.`, {
			cause: error,
		});
	}
}
