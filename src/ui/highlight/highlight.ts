import {
	createHighlighterCore,
	type HighlighterCore,
	type ThemeRegistration,
} from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { GRAMMAR_LOADERS, normalizeLanguage } from "./languages.js";
import tokenStyles from "./tokens.module.css";

/**
 * Single syntax-highlighted text span mapped to a CSS Module class name.
 * Carries no inline styles or HTML strings (C8, DESIGN §5.6).
 */
export type HighlightToken = {
	/** Raw source text for this token. */
	readonly content: string;
	/** Optional CSS Module class name for styling this token. */
	readonly className?: string;
};

/**
 * Ordered list of tokens representing a single source line.
 */
export type TokenLine = readonly HighlightToken[];

/** Internal name of the sentinel theme used to map TextMate scopes to CSS classes. */
const TOKEN_THEME_NAME = "lcr-tokens";

/**
 * Sentinel hex colors assigned to TextMate scope groups in `TOKEN_THEME`.
 * Shiki's TextMate engine resolves nested scope specificity into one color per token,
 * which `COLOR_TO_CLASS` then translates to a CSS Module class name.
 */
const SENTINEL_COLORS = {
	comment: "#000001",
	keyword: "#000002",
	string: "#000003",
	number: "#000004",
	constant: "#000005",
	function: "#000006",
	type: "#000007",
	variable: "#000008",
	property: "#000009",
	operator: "#00000a",
	punctuation: "#00000b",
	tag: "#00000c",
	attribute: "#00000d",
	regexp: "#00000e",
	heading: "#00000f",
	inserted: "#000010",
	deleted: "#000011",
} as const;

/** Maps each sentinel hex color back to its CSS Module class name. */
const COLOR_TO_CLASS: Readonly<Record<string, string | undefined>> = {
	[SENTINEL_COLORS.comment]: tokenStyles.comment,
	[SENTINEL_COLORS.keyword]: tokenStyles.keyword,
	[SENTINEL_COLORS.string]: tokenStyles.string,
	[SENTINEL_COLORS.number]: tokenStyles.number,
	[SENTINEL_COLORS.constant]: tokenStyles.constant,
	[SENTINEL_COLORS.function]: tokenStyles.function,
	[SENTINEL_COLORS.type]: tokenStyles.type,
	[SENTINEL_COLORS.variable]: tokenStyles.variable,
	[SENTINEL_COLORS.property]: tokenStyles.property,
	[SENTINEL_COLORS.operator]: tokenStyles.operator,
	[SENTINEL_COLORS.punctuation]: tokenStyles.punctuation,
	[SENTINEL_COLORS.tag]: tokenStyles.tag,
	[SENTINEL_COLORS.attribute]: tokenStyles.attribute,
	[SENTINEL_COLORS.regexp]: tokenStyles.regexp,
	[SENTINEL_COLORS.heading]: tokenStyles.heading,
	[SENTINEL_COLORS.inserted]: tokenStyles.inserted,
	[SENTINEL_COLORS.deleted]: tokenStyles.deleted,
};

/**
 * In-memory Shiki theme mapping TextMate scopes to sentinel colors.
 * Never emits colors to the DOM; only used to classify tokens into CSS classes.
 */
const TOKEN_THEME: ThemeRegistration = {
	name: TOKEN_THEME_NAME,
	type: "light",
	fg: "#000000",
	bg: "#ffffff",
	settings: [
		{
			scope: ["comment", "punctuation.definition.comment"],
			settings: { foreground: SENTINEL_COLORS.comment },
		},
		{
			scope: [
				"keyword",
				"storage.type",
				"storage.modifier",
				"variable.language",
			],
			settings: { foreground: SENTINEL_COLORS.keyword },
		},
		{
			scope: ["keyword.operator"],
			settings: { foreground: SENTINEL_COLORS.operator },
		},
		{
			scope: ["string", "punctuation.definition.string"],
			settings: { foreground: SENTINEL_COLORS.string },
		},
		{
			scope: ["string.regexp"],
			settings: { foreground: SENTINEL_COLORS.regexp },
		},
		{
			scope: ["constant.numeric"],
			settings: { foreground: SENTINEL_COLORS.number },
		},
		{
			scope: ["constant.language", "constant.other", "support.constant"],
			settings: { foreground: SENTINEL_COLORS.constant },
		},
		{
			scope: [
				"entity.name.function",
				"support.function",
				"meta.function-call entity.name.function",
			],
			settings: { foreground: SENTINEL_COLORS.function },
		},
		{
			scope: [
				"entity.name.type",
				"entity.name.class",
				"entity.name.interface",
				"entity.other.inherited-class",
				"support.type",
				"support.class",
			],
			settings: { foreground: SENTINEL_COLORS.type },
		},
		{
			scope: ["variable.other.property", "support.type.property-name"],
			settings: { foreground: SENTINEL_COLORS.property },
		},
		{
			scope: ["variable", "variable.parameter"],
			settings: { foreground: SENTINEL_COLORS.variable },
		},
		{
			scope: ["entity.name.tag"],
			settings: { foreground: SENTINEL_COLORS.tag },
		},
		{
			scope: ["entity.other.attribute-name"],
			settings: { foreground: SENTINEL_COLORS.attribute },
		},
		{
			scope: ["punctuation"],
			settings: { foreground: SENTINEL_COLORS.punctuation },
		},
		{
			scope: ["markup.heading", "entity.name.section"],
			settings: { foreground: SENTINEL_COLORS.heading },
		},
		{
			scope: ["markup.inserted"],
			settings: { foreground: SENTINEL_COLORS.inserted },
		},
		{
			scope: ["markup.deleted"],
			settings: { foreground: SENTINEL_COLORS.deleted },
		},
	],
};

/** Singleton Shiki highlighter promise using the pure JS regex engine (no WASM). */
let highlighterPromise: Promise<HighlighterCore> | null = null;

/** Deduplicates concurrent lazy grammar loads by canonical language id. */
const loadedLanguages = new Map<string, Promise<void>>();

/**
 * Syntax-highlights `text` using Shiki's JS regex engine and lazy grammar chunks.
 *
 * Returns one `TokenLine` per line in `text`. Each token carries raw text and an optional CSS
 * Module class name — never inline `style` attributes or HTML strings. Unknown languages or
 * plain text fall back to unstyled lines.
 *
 * @param text - Full file or code text to tokenize (lines separated by `\n`).
 * @param lang - Language id or alias (e.g. `"ts"`, `"typescript"`, `"python"`), or `null`.
 * @returns Highlighted token lines aligned 1:1 with `text.split("\n")`.
 */
export async function highlightFile(
	text: string,
	lang: string | null | undefined,
): Promise<TokenLine[]> {
	const canonicalLang = normalizeLanguage(lang);
	if (canonicalLang === null) {
		return splitPlainLines(text);
	}

	try {
		const highlighter = await getHighlighter();
		await ensureLanguageLoaded(highlighter, canonicalLang);
		const lines = highlighter.codeToTokensBase(text, {
			lang: canonicalLang,
			theme: TOKEN_THEME_NAME,
		});
		return lines.map((line) =>
			line.map((token) => {
				const className = token.color
					? COLOR_TO_CLASS[token.color.toLowerCase()]
					: undefined;
				return className !== undefined
					? { content: token.content, className }
					: { content: token.content };
			}),
		);
	} catch {
		// Fall back to plain text if a grammar fails to load or tokenize.
		return splitPlainLines(text);
	}
}

/**
 * Returns the shared `HighlighterCore` instance, creating it on first use.
 */
function getHighlighter(): Promise<HighlighterCore> {
	if (highlighterPromise === null) {
		highlighterPromise = createHighlighterCore({
			engine: createJavaScriptRegexEngine({ forgiving: true }),
			themes: [TOKEN_THEME],
			langs: [],
		});
	}
	return highlighterPromise;
}

/**
 * Lazily imports and registers the Shiki grammar for `canonicalLang` at most once.
 */
function ensureLanguageLoaded(
	highlighter: HighlighterCore,
	canonicalLang: string,
): Promise<void> {
	const existing = loadedLanguages.get(canonicalLang);
	if (existing !== undefined) {
		return existing;
	}
	const loader = GRAMMAR_LOADERS[canonicalLang];
	if (loader === undefined) {
		return Promise.resolve();
	}
	const loadPromise = loader().then((mod) =>
		highlighter.loadLanguage(mod.default),
	);
	loadedLanguages.set(canonicalLang, loadPromise);
	return loadPromise;
}

/**
 * Splits plain text into unstyled `TokenLine[]` aligned with `\n` line breaks.
 */
function splitPlainLines(text: string): TokenLine[] {
	return text
		.split("\n")
		.map((line) => (line.length > 0 ? [{ content: line }] : []));
}
