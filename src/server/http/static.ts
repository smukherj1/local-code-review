import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { MiddlewareHandler } from "hono";

/**
 * Source of static UI assets served by `serveUi`.
 * - `"dir"`: Reads files from an on-disk directory (`dist/ui/`).
 * - `"embedded"`: Reads files from a map of POSIX relative asset paths to backing file paths
 *   (such as Bunfs paths embedded into the standalone `lcr` binary).
 */
export type UiSource =
	| { readonly kind: "dir"; readonly dir: string }
	| { readonly kind: "embedded"; readonly assets: ReadonlyMap<string, string> };

/** Content types for the file extensions Vite emits into `dist/ui/`. */
const CONTENT_TYPES: Readonly<Record<string, string>> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".map": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".ico": "image/x-icon",
	".woff2": "font/woff2",
	".wasm": "application/wasm",
	".txt": "text/plain; charset=utf-8",
};

/** Content type used for files whose extension is not in `CONTENT_TYPES`. */
const DEFAULT_CONTENT_TYPE = "application/octet-stream";

/** Entry page of the SPA, also served for client-side routes without a file extension. */
const INDEX_FILE = "index.html";

/** Resolved static asset ready to be read and sent in an HTTP response. */
type ResolvedAsset = {
	/** Backing path readable via `readFile` (on-disk or Bunfs). */
	readonly filePath: string;
	/** Lowercase file extension including the leading dot, used for `Content-Type`. */
	readonly extension: string;
};

/**
 * Middleware that serves the built UI from `ui` for `GET` and `HEAD` requests.
 * A path with no file extension that matches no file falls back to `index.html`, so
 * client-side routes load the SPA. Malformed percent-encoding and traversal attempts
 * are never served. Requests it does not handle are passed to the next handler.
 *
 * @param ui - Directory or embedded asset map backing the static UI.
 * @returns Middleware serving static files.
 */
export function serveUi(ui: UiSource): MiddlewareHandler {
	const root = ui.kind === "dir" ? path.resolve(ui.dir) : null;
	return async (c, next) => {
		if (c.req.method !== "GET" && c.req.method !== "HEAD") {
			return next();
		}
		const resolved =
			ui.kind === "dir"
				? await resolveDirAsset(root as string, c.req.path)
				: resolveEmbeddedAsset(ui.assets, c.req.path);
		if (resolved === null) {
			return next();
		}
		const body = await readFile(resolved.filePath);
		const type = CONTENT_TYPES[resolved.extension] ?? DEFAULT_CONTENT_TYPE;
		// For HEAD, the runtime drops the body and keeps the headers.
		return c.body(body, 200, {
			"Content-Type": type,
			"Cache-Control": "no-cache",
		});
	};
}

/**
 * Decodes a request URL path and strips leading slashes, mapping `"/"` to `index.html`.
 *
 * @param urlPath - Raw request URL path.
 * @returns Relative path string, or `null` if percent-decoding fails.
 */
function decodeRelativePath(urlPath: string): string | null {
	let decoded: string;
	try {
		decoded = decodeURIComponent(urlPath);
	} catch {
		return null;
	}
	return decoded === "/" ? INDEX_FILE : decoded.replace(/^\/+/, "");
}

/**
 * Maps a URL path to a file inside `root`, applying the SPA fallback.
 *
 * @param root - Resolved absolute root directory of the built UI.
 * @param urlPath - Raw request URL path.
 * @returns The resolved file path and extension, or `null` if nothing should be served.
 */
async function resolveDirAsset(
	root: string,
	urlPath: string,
): Promise<ResolvedAsset | null> {
	const relative = decodeRelativePath(urlPath);
	if (relative === null) {
		return null;
	}
	const candidate = path.resolve(root, relative);
	// Refuse anything outside `root`, such as `/../secret` or an absolute path.
	if (candidate !== root && !candidate.startsWith(`${root}${path.sep}`)) {
		return null;
	}
	if (await isFile(candidate)) {
		return {
			filePath: candidate,
			extension: path.extname(candidate).toLowerCase(),
		};
	}
	if (path.extname(relative) !== "") {
		return null;
	}
	const index = path.join(root, INDEX_FILE);
	return (await isFile(index))
		? { filePath: index, extension: path.extname(INDEX_FILE).toLowerCase() }
		: null;
}

/**
 * Maps a URL path to an embedded asset in `assets`, applying the SPA fallback.
 *
 * @param assets - Map of POSIX relative asset paths to backing file paths.
 * @param urlPath - Raw request URL path.
 * @returns The resolved backing path and extension, or `null` if nothing should be served.
 */
function resolveEmbeddedAsset(
	assets: ReadonlyMap<string, string>,
	urlPath: string,
): ResolvedAsset | null {
	const relative = decodeRelativePath(urlPath);
	if (relative === null) {
		return null;
	}
	// Refuse null bytes, backslashes, and parent-directory traversal segments.
	if (
		relative.includes("\0") ||
		relative.includes("\\") ||
		relative.split("/").includes("..")
	) {
		return null;
	}
	const direct = assets.get(relative);
	if (direct !== undefined) {
		return {
			filePath: direct,
			extension: path.posix.extname(relative).toLowerCase(),
		};
	}
	// Missing paths with a file extension must 404 rather than fall back to index.html.
	if (path.posix.extname(relative) !== "") {
		return null;
	}
	const index = assets.get(INDEX_FILE);
	return index !== undefined
		? {
				filePath: index,
				extension: path.posix.extname(INDEX_FILE).toLowerCase(),
			}
		: null;
}

/**
 * Reports whether `filePath` exists and is a regular file.
 */
async function isFile(filePath: string): Promise<boolean> {
	try {
		return (await stat(filePath)).isFile();
	} catch {
		return false;
	}
}
