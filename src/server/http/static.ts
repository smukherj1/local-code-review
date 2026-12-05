import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { MiddlewareHandler } from "hono";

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

/**
 * Middleware that serves the built UI from `uiDir` for `GET` and `HEAD` requests.
 * A path with no file extension that matches no file falls back to `index.html`, so
 * client-side routes load the SPA. Paths that escape `uiDir` are never served.
 * Requests it does not handle are passed to the next handler.
 *
 * @param uiDir - Absolute path of the built UI directory (`dist/ui/`).
 * @returns Middleware serving static files.
 */
export function serveUi(uiDir: string): MiddlewareHandler {
	const root = path.resolve(uiDir);
	return async (c, next) => {
		if (c.req.method !== "GET" && c.req.method !== "HEAD") {
			return next();
		}
		const filePath = await resolveUiFile(root, c.req.path);
		if (filePath === null) {
			return next();
		}
		const body = await readFile(filePath);
		const type =
			CONTENT_TYPES[path.extname(filePath).toLowerCase()] ??
			DEFAULT_CONTENT_TYPE;
		// For HEAD, Node drops the body and keeps the headers.
		return c.body(body, 200, {
			"Content-Type": type,
			"Cache-Control": "no-cache",
		});
	};
}

/**
 * Maps a URL path to a file inside `root`, applying the SPA fallback.
 *
 * @returns The absolute file path, or `null` if nothing should be served.
 */
async function resolveUiFile(
	root: string,
	urlPath: string,
): Promise<string | null> {
	let decoded: string;
	try {
		decoded = decodeURIComponent(urlPath);
	} catch {
		return null;
	}
	const relative = decoded === "/" ? INDEX_FILE : decoded.replace(/^\/+/, "");
	const candidate = path.resolve(root, relative);
	// Refuse anything outside `root`, such as `/../secret` or an absolute path.
	if (candidate !== root && !candidate.startsWith(`${root}${path.sep}`)) {
		return null;
	}
	if (await isFile(candidate)) {
		return candidate;
	}
	if (path.extname(relative) !== "") {
		return null;
	}
	const index = path.join(root, INDEX_FILE);
	return (await isFile(index)) ? index : null;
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
