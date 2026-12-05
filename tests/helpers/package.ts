import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * Result of packing and installing the `lcr` tarball into a temporary prefix.
 */
export interface InstalledPackage {
	/** Absolute path to the installed `lcr` executable. */
	binPath: string;
	/** Absolute path to the packed `.tgz` tarball. */
	tarballPath: string;
	/** Removes the temporary directory holding the tarball and installed prefix. */
	cleanup: () => Promise<void>;
}

/**
 * Packs the repository via `npm pack` and installs the resulting tarball into
 * a temporary prefix directory.
 *
 * @param repoRoot - Path to the repository root containing `package.json` and `dist/`.
 * @returns Paths to the installed `lcr` binary and tarball, plus a cleanup callback.
 */
export async function installPackedLcr(
	repoRoot = path.resolve(import.meta.dirname, "../.."),
): Promise<InstalledPackage> {
	const tempDir = await mkdtemp(path.join(tmpdir(), "lcr-pack-"));
	const npmEnv = {
		...process.env,
		npm_config_cache: path.join(tempDir, "npm-cache"),
	};
	try {
		const { stdout } = await execFileAsync(
			"npm",
			["pack", "--pack-destination", tempDir, "--json"],
			{ cwd: repoRoot, env: npmEnv },
		);
		const packed = JSON.parse(stdout) as Array<{ filename: string }>;
		const filename = packed[0]?.filename;
		if (!filename) {
			throw new Error(`npm pack did not report a tarball filename: ${stdout}`);
		}

		const tarballPath = path.join(tempDir, filename);
		const prefixDir = path.join(tempDir, "prefix");

		await execFileAsync(
			"npm",
			[
				"install",
				"--prefix",
				prefixDir,
				"--no-audit",
				"--no-fund",
				"--offline",
				tarballPath,
			],
			{ cwd: repoRoot, env: npmEnv },
		);

		const binPath = path.join(prefixDir, "node_modules", ".bin", "lcr");
		return {
			binPath,
			tarballPath,
			cleanup: async () => {
				await rm(tempDir, { recursive: true, force: true });
			},
		};
	} catch (error) {
		await rm(tempDir, { recursive: true, force: true });
		throw new Error(`Failed to pack and install lcr tarball from ${repoRoot}`, {
			cause: error,
		});
	}
}
