import type { AnchorHTMLAttributes, ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import styles from "./Markdown.module.css";

/** Allowed URI schemes for Markdown links (C8). */
const SAFE_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/** Props for `<Markdown>`. */
export type MarkdownProps = {
	/** Raw Markdown content to render safely without raw HTML or images (C8). */
	readonly children: string;
};

/**
 * Renders Markdown safely without raw HTML, without images, and with links restricted
 * to `http:`, `https:`, and `mailto:` (C8, DESIGN §7).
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
					img: () => null,
				}}
			>
				{children}
			</ReactMarkdown>
		</div>
	);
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
