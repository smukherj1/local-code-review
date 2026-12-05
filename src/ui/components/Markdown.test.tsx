import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown } from "./Markdown.js";

describe("Markdown security (C8) [unit]", () => {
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
});
