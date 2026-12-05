import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type InstalledPackage, installPackedLcr } from "../helpers/package.js";

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

describe("packaging [e2e]", () => {
	let installed: InstalledPackage;

	beforeAll(async () => {
		installed = await installPackedLcr(REPO_ROOT);
	});

	afterAll(async () => {
		await installed?.cleanup();
	});

	it("runs bare `lcr`, `--help`, and `--version` from the installed tarball", async () => {
		// Setup: use the `lcr` binary installed from the packed tarball.
		// Expect: bare invocation, `--help`, and `--version` all exit 0 with expected output.
		const pkgRaw = await readFile(path.join(REPO_ROOT, "package.json"), "utf8");
		const pkg = JSON.parse(pkgRaw) as { version: string };

		const bare = await execFileAsync(installed.binPath, []);
		expect(bare.stdout).toContain("lcr server start");

		const help = await execFileAsync(installed.binPath, ["--help"]);
		expect(help.stdout).toContain("lcr server start");

		const version = await execFileAsync(installed.binPath, ["--version"]);
		expect(version.stdout.trim()).toBe(pkg.version);
	});

	it("packs only dist/, package.json, and LICENSE with zero dependencies, install scripts, or .node files", async () => {
		// Setup: inspect the packed `.tgz` archive produced by `npm pack`.
		// Expect: only allowed entries, no `.node` native addons (C3), no runtime dependencies (C4), and no install scripts.
		const { stdout: listOut } = await execFileAsync("tar", [
			"-tzf",
			installed.tarballPath,
		]);
		const entries = listOut
			.split("\n")
			.map((line) => line.trim())
			.filter(Boolean);

		expect(entries).toContain("package/dist/lcr.js");
		expect(entries).toContain("package/dist/ui/index.html");
		expect(entries).not.toContain("package/dist/lcr");

		for (const entry of entries) {
			expect(entry.endsWith(".node")).toBe(false);
			const allowed =
				entry === "package/package.json" ||
				entry === "package/LICENSE" ||
				entry.startsWith("package/dist/");
			expect(allowed).toBe(true);
		}

		const { stdout: packedPkgRaw } = await execFileAsync("tar", [
			"-xOzf",
			installed.tarballPath,
			"package/package.json",
		]);
		const packedPkg = JSON.parse(packedPkgRaw) as {
			dependencies?: Record<string, string>;
			scripts?: Record<string, string>;
		};

		expect(packedPkg.dependencies).toBeUndefined();
		expect(packedPkg.scripts?.preinstall).toBeUndefined();
		expect(packedPkg.scripts?.install).toBeUndefined();
		expect(packedPkg.scripts?.postinstall).toBeUndefined();
	});
});
