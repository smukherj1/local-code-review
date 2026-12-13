import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const DEPCRUISE_BIN = path.join(REPO_ROOT, "node_modules", ".bin", "depcruise");
const DEPCRUISE_CONFIG = path.join(REPO_ROOT, ".dependency-cruiser.cjs");

async function runDepcruiseFixture(
	files: Record<string, string>,
): Promise<{ exitCode: number; output: string }> {
	const dir = await mkdtemp(path.join(tmpdir(), "lcr-boundaries-"));
	try {
		await writeFile(
			path.join(dir, "tsconfig.json"),
			JSON.stringify({
				compilerOptions: {
					target: "ES2024",
					module: "ESNext",
					moduleResolution: "Bundler",
					types: ["node"],
				},
				include: ["src/**/*.ts"],
			}),
		);

		for (const [relPath, content] of Object.entries(files)) {
			const fullPath = path.join(dir, relPath);
			await mkdir(path.dirname(fullPath), { recursive: true });
			await writeFile(fullPath, content);
		}

		try {
			const { stdout, stderr } = await execFileAsync(
				DEPCRUISE_BIN,
				["--config", DEPCRUISE_CONFIG, "src"],
				{ cwd: dir },
			);
			return { exitCode: 0, output: `${stdout}\n${stderr}` };
		} catch (error) {
			const err = error as {
				code?: number;
				stdout?: string;
				stderr?: string;
			};
			return {
				exitCode: err.code ?? 1,
				output: `${err.stdout ?? ""}\n${err.stderr ?? ""}`,
			};
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

describe("import boundaries [integration]", () => {
	it("rejects node:* imports inside src/server/review", async () => {
		// Setup: temp fixture where `src/server/review/bad.ts` imports `node:fs`.
		// Expect: dependency-cruiser fails and names `server-review-no-node-builtins`.
		const result = await runDepcruiseFixture({
			"src/server/review/bad.ts":
				'import { readFileSync } from "node:fs";\nexport const read = readFileSync;\n',
		});

		expect(result.exitCode).not.toBe(0);
		expect(result.output).toContain("server-review-no-node-builtins");
	});

	it("rejects src/cli importing from src/server/storage", async () => {
		// Setup: temp fixture where `src/cli/bad.ts` imports `../server/storage/index.js`.
		// Expect: dependency-cruiser fails and names `cli-boundaries`.
		const result = await runDepcruiseFixture({
			"src/server/storage/index.ts": "export const storeMarker = 1;\n",
			"src/cli/bad.ts":
				'import { storeMarker } from "../server/storage/index.js";\nexport const x = storeMarker;\n',
		});

		expect(result.exitCode).not.toBe(0);
		expect(result.output).toContain("cli-boundaries");
	});

	it("rejects src/ui/header importing from src/ui/navigation", async () => {
		// Setup: temp fixture where `src/ui/header/bad.ts` imports `../navigation/index.js`.
		// Expect: dependency-cruiser fails and names `ui-header-boundaries`.
		const result = await runDepcruiseFixture({
			"src/ui/navigation/index.ts": "export const navMarker = 1;\n",
			"src/ui/header/bad.ts":
				'import { navMarker } from "../navigation/index.js";\nexport const x = navMarker;\n',
		});

		expect(result.exitCode).not.toBe(0);
		expect(result.output).toContain("ui-header-boundaries");
	});

	it("rejects src/ui/navigation importing from src/ui/threads", async () => {
		// Setup: temp fixture where `src/ui/navigation/bad.ts` imports `../threads/index.js`.
		// Expect: dependency-cruiser fails and names `ui-navigation-boundaries`.
		const result = await runDepcruiseFixture({
			"src/ui/threads/index.ts": "export const threadMarker = 1;\n",
			"src/ui/navigation/bad.ts":
				'import { threadMarker } from "../threads/index.js";\nexport const x = threadMarker;\n',
		});

		expect(result.exitCode).not.toBe(0);
		expect(result.output).toContain("ui-navigation-boundaries");
	});

	it("rejects src/ui/threads importing from src/ui/file-review", async () => {
		// Setup: temp fixture where `src/ui/threads/bad.ts` imports `../file-review/index.js`.
		// Expect: dependency-cruiser fails and names `ui-threads-boundaries`.
		const result = await runDepcruiseFixture({
			"src/ui/file-review/index.ts": "export const diffMarker = 1;\n",
			"src/ui/threads/bad.ts":
				'import { diffMarker } from "../file-review/index.js";\nexport const x = diffMarker;\n',
		});

		expect(result.exitCode).not.toBe(0);
		expect(result.output).toContain("ui-threads-boundaries");
	});

	it("rejects src/ui/workspace importing from src/ui/file-review", async () => {
		// Setup: temp fixture where `src/ui/workspace/bad.ts` imports `../file-review/index.js`.
		// Expect: dependency-cruiser fails and names `ui-workspace-boundaries`.
		const result = await runDepcruiseFixture({
			"src/ui/file-review/index.ts": "export const diffMarker = 1;\n",
			"src/ui/workspace/bad.ts":
				'import { diffMarker } from "../file-review/index.js";\nexport const x = diffMarker;\n',
		});

		expect(result.exitCode).not.toBe(0);
		expect(result.output).toContain("ui-workspace-boundaries");
	});

	it("rejects src/ui/file-review importing from src/ui/navigation", async () => {
		// Setup: temp fixture where `src/ui/file-review/bad.ts` imports `../navigation/index.js`.
		// Expect: dependency-cruiser fails and names `ui-file-review-boundaries`.
		const result = await runDepcruiseFixture({
			"src/ui/navigation/index.ts": "export const navMarker = 1;\n",
			"src/ui/file-review/bad.ts":
				'import { navMarker } from "../navigation/index.js";\nexport const x = navMarker;\n',
		});

		expect(result.exitCode).not.toBe(0);
		expect(result.output).toContain("ui-file-review-boundaries");
	});

	it("rejects UI leaf utilities importing feature folders", async () => {
		// Setup: temp fixture where `src/ui/markdown/bad.ts` imports `../threads/index.js`.
		// Expect: dependency-cruiser fails and names `ui-leaf-utilities-boundaries`.
		const result = await runDepcruiseFixture({
			"src/ui/threads/index.ts": "export const threadMarker = 1;\n",
			"src/ui/markdown/bad.ts":
				'import { threadMarker } from "../threads/index.js";\nexport const x = threadMarker;\n',
		});

		expect(result.exitCode).not.toBe(0);
		expect(result.output).toContain("ui-leaf-utilities-boundaries");
	});
});
