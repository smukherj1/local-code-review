import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type KeyboardShortcutHandlers,
	KeyboardShortcutsOverlay,
	useKeyboardShortcuts,
} from "./KeyboardShortcutsOverlay.js";

/** Test harness mounting `useKeyboardShortcuts`, `<KeyboardShortcutsOverlay>`, and a Composer textarea. */
function ShortcutHarness({
	handlers,
}: {
	readonly handlers: KeyboardShortcutHandlers;
}) {
	const [helpOpen, setHelpOpen] = useState(false);
	useKeyboardShortcuts({
		...handlers,
		onToggleHelp: () => {
			handlers.onToggleHelp();
			setHelpOpen((prev) => !prev);
		},
	});
	return (
		<div>
			<textarea aria-label="Composer comment" />
			<KeyboardShortcutsOverlay
				open={helpOpen}
				onClose={() => setHelpOpen(false)}
			/>
		</div>
	);
}

describe("Keyboard shortcuts and ? overlay (U5) [unit]", () => {
	afterEach(() => {
		cleanup();
	});

	it("fires each shortcut action and opens the ? overlay", () => {
		// Setup: mount the shortcut harness with spy callbacks for every U5 action.
		// Expect: pressing each shortcut key fires its matching callback once, and `?`
		// opens the Keyboard shortcuts dialog listing the shortcuts.
		const handlers: KeyboardShortcutHandlers = {
			onNextFile: vi.fn(),
			onPrevFile: vi.fn(),
			onNextHunk: vi.fn(),
			onPrevHunk: vi.fn(),
			onNextThread: vi.fn(),
			onPrevThread: vi.fn(),
			onStartComment: vi.fn(),
			onSubmit: vi.fn(),
			onResolveThread: vi.fn(),
			onToggleHelp: vi.fn(),
		};

		render(<ShortcutHarness handlers={handlers} />);

		fireEvent.keyDown(window, { key: "]" });
		fireEvent.keyDown(window, { key: "[" });
		fireEvent.keyDown(window, { key: "j" });
		fireEvent.keyDown(window, { key: "k" });
		fireEvent.keyDown(window, { key: "n" });
		fireEvent.keyDown(window, { key: "p" });
		fireEvent.keyDown(window, { key: "c" });
		fireEvent.keyDown(window, { key: "s" });
		fireEvent.keyDown(window, { key: "r" });
		fireEvent.keyDown(window, { key: "?" });

		expect(handlers.onNextFile).toHaveBeenCalledTimes(1);
		expect(handlers.onPrevFile).toHaveBeenCalledTimes(1);
		expect(handlers.onNextHunk).toHaveBeenCalledTimes(1);
		expect(handlers.onPrevHunk).toHaveBeenCalledTimes(1);
		expect(handlers.onNextThread).toHaveBeenCalledTimes(1);
		expect(handlers.onPrevThread).toHaveBeenCalledTimes(1);
		expect(handlers.onStartComment).toHaveBeenCalledTimes(1);
		expect(handlers.onSubmit).toHaveBeenCalledTimes(1);
		expect(handlers.onResolveThread).toHaveBeenCalledTimes(1);
		expect(handlers.onToggleHelp).toHaveBeenCalledTimes(1);

		// Verify the ? overlay is now visible and lists shortcuts.
		const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
		expect(dialog.textContent).toContain("Next file");
		expect(dialog.textContent).toContain("Submit drafts");

		// Escape closes the overlay.
		fireEvent.keyDown(window, { key: "Escape" });
		expect(
			screen.queryByRole("dialog", { name: "Keyboard shortcuts" }),
		).toBeNull();
	});

	it("ignores shortcuts while typing in a Composer textarea", () => {
		// Setup: focus inside the Composer textarea and dispatch shortcut keydown events on it.
		// Expect: zero shortcut callbacks fire.
		const handlers: KeyboardShortcutHandlers = {
			onNextFile: vi.fn(),
			onPrevFile: vi.fn(),
			onNextHunk: vi.fn(),
			onPrevHunk: vi.fn(),
			onNextThread: vi.fn(),
			onPrevThread: vi.fn(),
			onStartComment: vi.fn(),
			onSubmit: vi.fn(),
			onResolveThread: vi.fn(),
			onToggleHelp: vi.fn(),
		};

		render(<ShortcutHarness handlers={handlers} />);
		const textarea = screen.getByLabelText("Composer comment");
		textarea.focus();

		for (const key of ["]", "[", "j", "k", "n", "p", "c", "s", "r", "?"]) {
			fireEvent.keyDown(textarea, { key });
		}

		for (const fn of Object.values(handlers)) {
			expect(fn).not.toHaveBeenCalled();
		}
	});
});
