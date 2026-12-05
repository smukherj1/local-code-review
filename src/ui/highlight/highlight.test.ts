import { describe, expect, it } from "vitest";
import { detectLanguage, highlightFile } from "./index.js";

describe("highlightFile [unit]", () => {
	it("returns CSS-classed tokens with no style attributes or HTML strings", async () => {
		// Setup: a multi-line TypeScript snippet containing a comment, keyword, string, and number.
		const source = [
			"// greeting helper",
			"export function greet(name: string): string {",
			"\tconst count = 42;",
			'\treturn "hello " + name + " (" + count + ")";',
			"}",
		].join("\n");

		// Call highlightFile; expects 1:1 line alignment, CSS class names, and no inline HTML/styles.
		const lines = await highlightFile(source, "ts");

		expect(lines).toHaveLength(5);
		expect(
			lines.map((line) => line.map((token) => token.content).join("")),
		).toEqual(source.split("\n"));

		const allTokens = lines.flat();
		const classedTokens = allTokens.filter(
			(token) =>
				typeof token.className === "string" && token.className.length > 0,
		);
		expect(classedTokens.length).toBeGreaterThan(0);

		for (const token of allTokens) {
			expect("style" in token).toBe(false);
			if (token.className !== undefined) {
				expect(token.className).not.toMatch(/style\s*=|<[a-z]/i);
			}
		}
	});

	it("falls back to unstyled plain lines for unknown or null languages", async () => {
		// Setup: plain text input with an unsupported language id.
		const source = "alpha\nbeta";

		// Call highlightFile; expects plain tokens preserving exact line contents without throwing.
		const lines = await highlightFile(source, "unknown-lang-xyz");

		expect(lines).toEqual([[{ content: "alpha" }], [{ content: "beta" }]]);
	});

	it("detects canonical languages from file paths", () => {
		// Verifies extension aliases, exact basenames, and unknown extensions.
		expect(detectLanguage("src/ui/App.tsx")).toBe("tsx");
		expect(detectLanguage("src/main.ts")).toBe("typescript");
		expect(detectLanguage("Dockerfile")).toBe("dockerfile");
		expect(detectLanguage("Makefile")).toBe("makefile");
		expect(detectLanguage("README.unknown")).toBeNull();
	});
});
