import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown } from "./Markdown.js";

describe("Markdown security and highlighting (C8, T6) [unit]", () => {
	afterEach(() => {
		cleanup();
	});

	it("renders raw <script>, <img>, Markdown images, and javascript: links inert while allowing https and mailto", () => {
		// Setup: Markdown containing raw HTML script/img tags, a Markdown image, a javascript: link,
		// and allowed https + mailto links.
		// Expect: zero <script> or <img> elements, zero <a> elements with javascript: href,
		// and safe https/mailto links rendered as <a>.
		const source = [
			"<script>window.__xss = true;</script>",
			'<img src="https://evil.example/pixel.png" onerror="alert(1)" />',
			"![remote](https://evil.example/banner.png)",
			"[bad link](javascript:alert(1))",
			"[safe web](https://example.com/docs)",
			"[safe mail](mailto:dev@example.com)",
		].join("\n\n");

		const { container } = render(<Markdown>{source}</Markdown>);

		expect(container.querySelector("script")).toBeNull();
		expect(container.querySelector("img")).toBeNull();

		const links = Array.from(container.querySelectorAll("a"));
		const hrefs = links.map((anchor) => anchor.getAttribute("href"));

		expect(hrefs).toEqual([
			"https://example.com/docs",
			"mailto:dev@example.com",
		]);
		expect(container.textContent).toContain("bad link");
	});

	it("highlights fenced ```ts code blocks with Shiki token classes and no inline styles (T6)", async () => {
		// Setup: Markdown containing a fenced TypeScript code block.
		// Expect: Shiki tokenizes the block into <span> elements carrying CSS Module classes,
		// with no inline style attributes anywhere in the rendered code block.
		const source = "```ts\nconst answer: number = 42;\n```";

		const { container } = render(<Markdown>{source}</Markdown>);

		await waitFor(() => {
			const code = container.querySelector("pre code");
			expect(code).not.toBeNull();
			const classedSpans = Array.from(
				code?.querySelectorAll("span[class]") ?? [],
			).filter((el) => (el.getAttribute("class") ?? "").length > 0);
			expect(classedSpans.length).toBeGreaterThan(0);
		});

		const code = container.querySelector("pre code");
		expect(code?.textContent).toBe("const answer: number = 42;");
		expect(code?.querySelector("[style]")).toBeNull();
	});
});
