/**
 * Map of POSIX relative UI asset paths (such as `"index.html"` or `"assets/app.js"`)
 * to embedded Bunfs file paths when compiled into the standalone `lcr` binary.
 *
 * `null` in Node, dev, and test builds; replaced at build time by `scripts/build-cli-bin.ts`.
 */
export const EMBEDDED_UI: ReadonlyMap<string, string> | null = null;
