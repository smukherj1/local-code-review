import {
	type AnchorHTMLAttributes,
	type HTMLAttributes,
	type ReactNode,
	useEffect,
	useState,
} from "react";
import ReactMarkdown from "react-markdown";
import { highlightFile, type TokenLine } from "../highlight/index.js";
import styles from "./Markdown.module.css";

/** Allowed URI schemes for Markdown links (C8). */
const SAFE_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/** Pattern matching `react-markdown`'s `language-<id>` class on fenced code blocks. */
const FENCED_LANG_PATTERN = /(?:^|\s)language-([^\s]+)/;

/** Props for `<Markdown>`. */
export type MarkdownProps = {
	/** Raw Markdown content to render safely without raw HTML or images (C8). */
	readonly children: string;
};

/**
 * Renders Markdown safely without raw HTML, without images, with links restricted
 * to `http:`, `https:`, and `mailto:` (C8, DESIGN §7), and with fenced code blocks
 * syntax-highlighted via Shiki token classes (T6).
 *
 * @param props - Markdown source text to render.
 */
export function Markdown({ children }: MarkdownProps) {
	return (
		<div className={styles.markdown}>
			<ReactMarkdown
				urlTransform={transformMarkdownUrl}
				components={{
					a: SafeLink,
					code: HighlightedCode,
					img: () => null,
				}}
			>
				{children}
			</ReactMarkdown>
		</div>
	);
}

/**
 * Renders a Markdown `<code>` element. Fenced code blocks carrying a `language-*`
 * class are syntax-highlighted asynchronously with Shiki and rendered as `<span>`
 * elements with CSS Module token classes (T6, C8). Inline code renders unchanged.
 */
function HighlightedCode({
	className,
	children,
}: HTMLAttributes<HTMLElement> & { children?: ReactNode }) {
	const lang = extractFenceLanguage(className);
	const rawText = extractCodeText(children);
	const [tokenLines, setTokenLines] = useState<readonly TokenLine[] | null>(
		null,
	);

	useEffect(() => {
		if (lang === null) {
			setTokenLines(null);
			return;
		}
		let cancelled = false;
		setTokenLines(null);
		void highlightFile(rawText, lang).then((lines) => {
			if (!cancelled) {
				setTokenLines(lines);
			}
		});
		return () => {
			cancelled = true;
		};
	}, [lang, rawText]);

	if (lang === null || tokenLines === null) {
		return <code className={className}>{children}</code>;
	}

	let lineOffset = 0;
	return (
		<code className={className}>
			{tokenLines.map((line) => {
				const lineStart = lineOffset;
				let tokenOffset = lineStart;
				const renderedTokens = line.map((token) => {
					const start = tokenOffset;
					tokenOffset += token.content.length;
					return token.className !== undefined ? (
						<span key={start} className={token.className}>
							{token.content}
						</span>
					) : (
						<span key={start}>{token.content}</span>
					);
				});
				lineOffset = tokenOffset + 1;
				const isLastLine = lineOffset > rawText.length;
				return (
					<span key={lineStart}>
						{renderedTokens}
						{isLastLine ? null : "\n"}
					</span>
				);
			})}
		</code>
	);
}

/**
 * Extracts the language identifier from a fenced code block's `language-<id>` class,
 * or returns `null` for inline code and unlabeled blocks.
 */
function extractFenceLanguage(className: string | undefined): string | null {
	if (className === undefined) {
		return null;
	}
	const match = FENCED_LANG_PATTERN.exec(className);
	return match?.[1] ?? null;
}

/**
 * Normalizes `react-markdown` code children to a plain string without the single
 * trailing newline that CommonMark appends to fenced code blocks.
 */
function extractCodeText(children: ReactNode): string {
	const text =
		typeof children === "string"
			? children
			: Array.isArray(children)
				? children
						.map((part) => (typeof part === "string" ? part : ""))
						.join("")
				: "";
	return text.endsWith("\n") ? text.slice(0, -1) : text;
}

/**
 * Renders a Markdown link as an external `<a>` only when its `href` uses an allowed protocol;
 * otherwise renders plain text so unsafe schemes like `javascript:` are inert.
 */
function SafeLink({
	href,
	children,
}: AnchorHTMLAttributes<HTMLAnchorElement> & { children?: ReactNode }) {
	const safeHref = href !== undefined ? sanitizeLinkUrl(href) : null;
	if (safeHref === null) {
		return <span>{children}</span>;
	}
	return (
		<a href={safeHref} target="_blank" rel="noopener noreferrer">
			{children}
		</a>
	);
}

/**
 * URL transform passed to `react-markdown` that strips any URL outside `http(s)` and `mailto`.
 */
function transformMarkdownUrl(url: string): string {
	return sanitizeLinkUrl(url) ?? "";
}

/**
 * Validates that a URL uses an explicitly allowed protocol (`http:`, `https:`, or `mailto:`).
 */
function sanitizeLinkUrl(rawUrl: string): string | null {
	const trimmed = rawUrl.trim();
	if (trimmed.length === 0) {
		return null;
	}
	try {
		const parsed = new URL(trimmed);
		return SAFE_LINK_PROTOCOLS.has(parsed.protocol) ? trimmed : null;
	} catch {
		return null;
	}
}
