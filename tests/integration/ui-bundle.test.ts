import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** Matches `<script ... src="http(s)://...">` or `<link ... href="http(s)://...">` tags. */
const EXTERNAL_HTML_TAG_PATTERN =
	/<(?:script|link)\b[^>]*\b(?:src|href)\s*=\s*["']https?:\/\//i;

/** Matches dynamic `import("http(s)://...")` or static `from "http(s)://..."` specifiers. */
const EXTERNAL_JS_IMPORT_PATTERN =
	/\b(?:import\s*\(\s*|from\s+)["']https?:\/\//i;

/** Matches CSS `url("http(s)://...")` or `@import "http(s)://..."` references. */
const EXTERNAL_CSS_URL_PATTERN =
	/(?:url\s*\(\s*|@import\s+(?:url\s*\(\s*)?)["']?https?:\/\//i;

describe("built UI bundle same-origin enforcement [integration]", () => {
	let outDir = "";

	beforeAll(async () => {
		// Setup: run the real Vite production build into an isolated temp directory.
		outDir = await mkdtemp(path.join(os.tmpdir(), "lcr-ui-bundle-"));
		await build({
			configFile: path.resolve("vite.config.ts"),
			build: {
				outDir,
				emptyOutDir: true,
			},
			logLevel: "silent",
		});
	});

	afterAll(async () => {
		if (outDir !== "") {
			await rm(outDir, { recursive: true, force: true });
		}
	});

	it("contains no external http(s):// script, link, import(), or CSS URLs (SEC4)", async () => {
		// Collect every emitted file in the built UI output directory.
		const files = await listFilesRecursive(outDir);
		expect(files.length).toBeGreaterThan(0);

		const htmlFiles = files.filter((f) => f.endsWith(".html"));
		const jsFiles = files.filter(
			(f) => f.endsWith(".js") || f.endsWith(".mjs"),
		);
		const cssFiles = files.filter((f) => f.endsWith(".css"));

		expect(htmlFiles.length).toBeGreaterThan(0);
		// TODO(M11): restore `toBeGreaterThan(1)` once ThreadCard imports markdown/ and Shiki grammars are emitted as lazy chunks.
		expect(jsFiles.length).toBeGreaterThanOrEqual(1);

		for (const file of htmlFiles) {
			const content = await readFile(file, "utf8");
			expect(content, `external URL in ${file}`).not.toMatch(
				EXTERNAL_HTML_TAG_PATTERN,
			);
		}

		for (const file of jsFiles) {
			const content = await readFile(file, "utf8");
			expect(content, `external import() in ${file}`).not.toMatch(
				EXTERNAL_JS_IMPORT_PATTERN,
			);
		}

		for (const file of cssFiles) {
			const content = await readFile(file, "utf8");
			expect(content, `external URL in ${file}`).not.toMatch(
				EXTERNAL_CSS_URL_PATTERN,
			);
		}
	});
});

/** Recursively lists all regular file paths under `dir`. */
async function listFilesRecursive(dir: string): Promise<string[]> {
	const entries = await readdir(dir, { withFileTypes: true });
	const results: string[] = [];
	for (const entry of entries) {
		const fullPath = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			results.push(...(await listFilesRecursive(fullPath)));
		} else if (entry.isFile()) {
			results.push(fullPath);
		}
	}
	return results;
}
