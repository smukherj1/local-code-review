import type { LanguageRegistration } from "shiki/core";

/**
 * Dynamic grammar loader returning a Shiki language module.
 * Each loader is a static `import(...)` so Vite emits one lazy chunk per language.
 */
export type GrammarLoader = () => Promise<{
	default: LanguageRegistration[];
}>;

/**
 * Curated lazy grammar loaders keyed by canonical Shiki language id.
 * Keeping an explicit map avoids bundling hundreds of unused grammars into `dist/ui/`.
 */
export const GRAMMAR_LOADERS: Readonly<Record<string, GrammarLoader>> = {
	c: () => import("shiki/langs/c.mjs"),
	cpp: () => import("shiki/langs/cpp.mjs"),
	css: () => import("shiki/langs/css.mjs"),
	diff: () => import("shiki/langs/diff.mjs"),
	dockerfile: () => import("shiki/langs/dockerfile.mjs"),
	go: () => import("shiki/langs/go.mjs"),
	graphql: () => import("shiki/langs/graphql.mjs"),
	hcl: () => import("shiki/langs/hcl.mjs"),
	html: () => import("shiki/langs/html.mjs"),
	ini: () => import("shiki/langs/ini.mjs"),
	java: () => import("shiki/langs/java.mjs"),
	javascript: () => import("shiki/langs/javascript.mjs"),
	json: () => import("shiki/langs/json.mjs"),
	jsonc: () => import("shiki/langs/jsonc.mjs"),
	jsx: () => import("shiki/langs/jsx.mjs"),
	kotlin: () => import("shiki/langs/kotlin.mjs"),
	lua: () => import("shiki/langs/lua.mjs"),
	makefile: () => import("shiki/langs/makefile.mjs"),
	markdown: () => import("shiki/langs/markdown.mjs"),
	php: () => import("shiki/langs/php.mjs"),
	python: () => import("shiki/langs/python.mjs"),
	ruby: () => import("shiki/langs/ruby.mjs"),
	rust: () => import("shiki/langs/rust.mjs"),
	scss: () => import("shiki/langs/scss.mjs"),
	shellscript: () => import("shiki/langs/shellscript.mjs"),
	sql: () => import("shiki/langs/sql.mjs"),
	swift: () => import("shiki/langs/swift.mjs"),
	toml: () => import("shiki/langs/toml.mjs"),
	tsx: () => import("shiki/langs/tsx.mjs"),
	typescript: () => import("shiki/langs/typescript.mjs"),
	xml: () => import("shiki/langs/xml.mjs"),
	yaml: () => import("shiki/langs/yaml.mjs"),
	zig: () => import("shiki/langs/zig.mjs"),
};

/** Common language aliases and file extensions mapped to canonical Shiki ids. */
const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
	bash: "shellscript",
	cc: "cpp",
	cjs: "javascript",
	cts: "typescript",
	cxx: "cpp",
	gql: "graphql",
	h: "c",
	hh: "cpp",
	hpp: "cpp",
	htm: "html",
	js: "javascript",
	kt: "kotlin",
	kts: "kotlin",
	md: "markdown",
	mdx: "markdown",
	mjs: "javascript",
	mk: "makefile",
	mts: "typescript",
	py: "python",
	rb: "ruby",
	rs: "rust",
	sh: "shellscript",
	svg: "xml",
	tf: "hcl",
	tfvars: "hcl",
	ts: "typescript",
	yml: "yaml",
	zsh: "shellscript",
};

/** Exact lowercase basenames mapped to canonical Shiki ids. */
const BASENAME_LANGUAGES: Readonly<Record<string, string>> = {
	dockerfile: "dockerfile",
	gnumakefile: "makefile",
	makefile: "makefile",
	"tsconfig.json": "jsonc",
};

/**
 * Resolves a language name or alias to a supported canonical Shiki language id.
 *
 * @param lang - Requested language name or alias, or `null`/`undefined` for plain text.
 * @returns Canonical language id present in `GRAMMAR_LOADERS`, or `null` if unsupported.
 */
export function normalizeLanguage(
	lang: string | null | undefined,
): string | null {
	if (!lang) {
		return null;
	}
	const lowered = lang.trim().toLowerCase();
	if (lowered in GRAMMAR_LOADERS) {
		return lowered;
	}
	const aliased = LANGUAGE_ALIASES[lowered];
	if (aliased && aliased in GRAMMAR_LOADERS) {
		return aliased;
	}
	return null;
}

/**
 * Infers a supported Shiki language id from a workspace-relative file path.
 *
 * @param filePath - Workspace-relative file path (e.g. `"src/ui/App.tsx"`).
 * @returns Canonical language id, or `null` when the file type has no grammar.
 */
export function detectLanguage(filePath: string): string | null {
	const slashIndex = filePath.lastIndexOf("/");
	const basename = (
		slashIndex >= 0 ? filePath.slice(slashIndex + 1) : filePath
	).toLowerCase();

	const exactMatch = BASENAME_LANGUAGES[basename];
	if (exactMatch) {
		return exactMatch;
	}

	const dotIndex = basename.lastIndexOf(".");
	if (dotIndex <= 0 || dotIndex === basename.length - 1) {
		return null;
	}
	const ext = basename.slice(dotIndex + 1);
	return normalizeLanguage(ext);
}
