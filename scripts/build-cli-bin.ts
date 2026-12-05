import { readdir, stat } from "node:fs/promises";
import path from "node:path";

/** Root of the repository. */
const REPO_ROOT = path.resolve(import.meta.dirname, "..");

/** Built UI output directory whose files are embedded into the standalone binary. */
const UI_DIR = path.join(REPO_ROOT, "dist", "ui");

/** Required entry page confirming `build:ui` has been run before compiling the binary. */
const UI_INDEX = path.join(UI_DIR, "index.html");

/** Stub module replaced at build time with static `with { type: "file" }` imports. */
const EMBEDDED_UI_MODULE = path.resolve(
	REPO_ROOT,
	"src",
	"server",
	"http",
	"embedded-ui.ts",
);

/** CLI entrypoint compiled into the standalone binary. */
const ENTRYPOINT = path.join(REPO_ROOT, "src", "main.ts");

/** Output path of the standalone compiled binary. */
const OUTFILE = path.join(REPO_ROOT, "dist", "lcr");

/** One discovered UI file to embed in the compiled binary. */
type UiAsset = {
	/** POSIX relative path under `dist/ui/` (used as the lookup key in `EMBEDDED_UI`). */
	readonly relativePath: string;
	/** Absolute on-disk path imported with `{ type: "file" }`. */
	readonly absPath: string;
};

/**
 * Verifies that `dist/ui/index.html` exists and is a regular file.
 *
 * @throws {Error} If the UI has not been built yet.
 */
async function assertUiBuilt(): Promise<void> {
	try {
		const info = await stat(UI_INDEX);
		if (!info.isFile()) {
			throw new Error(`Expected "${UI_INDEX}" to be a file.`);
		}
	} catch (error) {
		throw new Error(
			`Built UI not found at "${UI_INDEX}". Run "bun run build:ui" first.`,
			{ cause: error },
		);
	}
}

/**
 * Recursively walks `dir` and returns all files sorted by their POSIX relative path.
 *
 * @param dir - Directory to walk.
 * @param baseDir - Root directory used to compute relative paths.
 * @returns Sorted list of discovered UI assets.
 */
async function collectUiAssets(
	dir: string,
	baseDir: string,
): Promise<UiAsset[]> {
	const entries = await readdir(dir, { withFileTypes: true });
	const assets: UiAsset[] = [];

	for (const entry of entries) {
		const absPath = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			assets.push(...(await collectUiAssets(absPath, baseDir)));
			continue;
		}
		if (!entry.isFile()) {
			continue;
		}
		const relativePath = path
			.relative(baseDir, absPath)
			.split(path.sep)
			.join("/");
		assets.push({ relativePath, absPath });
	}

	assets.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
	return assets;
}

/**
 * Generates TypeScript source for `embedded-ui.ts` that imports every UI asset with
 * `{ type: "file" }` so Bun embeds them into the compiled binary's virtual filesystem.
 *
 * @param assets - UI assets discovered under `dist/ui/`.
 * @returns TypeScript module source exporting `EMBEDDED_UI`.
 */
function generateEmbeddedUiModule(assets: readonly UiAsset[]): string {
	const imports = assets.map(
		(asset, index) =>
			`import f${index} from ${JSON.stringify(asset.absPath)} with { type: "file" };`,
	);
	const entries = assets.map(
		(asset, index) => `\t[${JSON.stringify(asset.relativePath)}, f${index}],`,
	);
	return [
		...imports,
		"export const EMBEDDED_UI: ReadonlyMap<string, string> | null = new Map<string, string>([",
		...entries,
		"]);",
		"",
	].join("\n");
}

/**
 * Builds the standalone `dist/lcr` binary with all `dist/ui/` assets embedded.
 */
async function main(): Promise<void> {
	await assertUiBuilt();
	const assets = await collectUiAssets(UI_DIR, UI_DIR);
	let injected = false;

	const result = await Bun.build({
		entrypoints: [ENTRYPOINT],
		compile: {
			outfile: OUTFILE,
		},
		plugins: [
			{
				name: "embed-ui-assets",
				setup(build) {
					build.onLoad({ filter: /embedded-ui\.ts$/ }, (args) => {
						if (path.resolve(args.path) !== EMBEDDED_UI_MODULE) {
							return undefined;
						}
						injected = true;
						return {
							contents: generateEmbeddedUiModule(assets),
							loader: "ts",
						};
					});
				},
			},
		],
	});

	if (!result.success) {
		for (const log of result.logs) {
			console.error(log);
		}
		process.exit(1);
	}

	if (!injected) {
		throw new Error(
			`Embed plugin did not intercept "${EMBEDDED_UI_MODULE}"; UI assets were not embedded.`,
		);
	}
}

await main();
