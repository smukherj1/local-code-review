import { useEffect } from "react";
import styles from "./KeyboardShortcutsOverlay.module.css";

/** Single keyboard shortcut entry displayed in the `?` help overlay (U5). */
export type KeyboardShortcutInfo = {
	/** Human-readable key label shown in `<kbd>`. */
	readonly keys: string;
	/** Short description of the action triggered by the shortcut. */
	readonly description: string;
};

/** Ordered list of all Reviewer keyboard shortcuts shown in the `?` overlay (U5). */
export const KEYBOARD_SHORTCUTS: readonly KeyboardShortcutInfo[] = [
	{ keys: "]", description: "Next file" },
	{ keys: "[", description: "Previous file" },
	{ keys: "j", description: "Next hunk" },
	{ keys: "k", description: "Previous hunk" },
	{ keys: "n", description: "Next thread" },
	{ keys: "p", description: "Previous thread" },
	{ keys: "c", description: "Start a comment" },
	{ keys: "s", description: "Submit drafts" },
	{ keys: "r", description: "Resolve active thread" },
	{ keys: "Ctrl/Cmd + P", description: "Go to file" },
	{ keys: "?", description: "Show or hide keyboard shortcuts" },
];

/** Action callbacks invoked by `useKeyboardShortcuts` (U5). */
export type KeyboardShortcutHandlers = {
	/** Navigate to the next file (`]`). */
	readonly onNextFile: () => void;
	/** Navigate to the previous file (`[`). */
	readonly onPrevFile: () => void;
	/** Navigate to the next hunk (`j`). */
	readonly onNextHunk: () => void;
	/** Navigate to the previous hunk (`k`). */
	readonly onPrevHunk: () => void;
	/** Navigate to the next Thread (`n`). */
	readonly onNextThread: () => void;
	/** Navigate to the previous Thread (`p`). */
	readonly onPrevThread: () => void;
	/** Start a new Comment (`c`). */
	readonly onStartComment: () => void;
	/** Submit pending Drafts (`s`). */
	readonly onSubmit: () => void;
	/** Resolve the active Thread (`r`). */
	readonly onResolveThread: () => void;
	/** Toggle the `?` shortcuts help overlay (`?`). */
	readonly onToggleHelp: () => void;
};

/**
 * Registers global Reviewer keyboard shortcuts on `window` (U5).
 *
 * Shortcuts are ignored whenever `enabled` is `false`, a modifier key (`Ctrl`, `Meta`, `Alt`)
 * is held, or focus is inside an editable control (`input`, `textarea`, `select`, or
 * `contentEditable`) such as a `<Composer>`.
 *
 * @param handlers - Action callbacks for each shortcut.
 * @param enabled - Whether shortcuts are currently active (default `true`).
 */
export function useKeyboardShortcuts(
	handlers: KeyboardShortcutHandlers,
	enabled = true,
): void {
	useEffect(() => {
		if (!enabled) {
			return;
		}
		const handleKeyDown = (event: KeyboardEvent): void => {
			if (event.ctrlKey || event.metaKey || event.altKey) {
				return;
			}
			if (isEditableTarget(event.target)) {
				return;
			}
			const action = lookupShortcutAction(event.key, handlers);
			if (action === null) {
				return;
			}
			event.preventDefault();
			action();
		};
		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, [handlers, enabled]);
}

/** Props for `<KeyboardShortcutsOverlay>`. */
export type KeyboardShortcutsOverlayProps = {
	/** Whether the overlay dialog is visible. */
	readonly open: boolean;
	/** Called when the user closes the overlay via button, backdrop, or Escape. */
	readonly onClose: () => void;
};

/**
 * Modal overlay listing all Reviewer keyboard shortcuts, toggled by `?` (U5).
 *
 * @param props - Visibility flag and close callback.
 */
export function KeyboardShortcutsOverlay({
	open,
	onClose,
}: KeyboardShortcutsOverlayProps) {
	useEffect(() => {
		if (!open) {
			return;
		}
		const handleEscape = (event: KeyboardEvent): void => {
			if (event.key === "Escape") {
				event.preventDefault();
				onClose();
			}
		};
		window.addEventListener("keydown", handleEscape);
		return () => window.removeEventListener("keydown", handleEscape);
	}, [open, onClose]);

	if (!open) {
		return null;
	}

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: backdrop dismisses the modal on click
		<div
			className={styles.backdrop}
			role="presentation"
			data-testid="shortcuts-overlay-backdrop"
			onClick={(event) => {
				if (event.target === event.currentTarget) {
					onClose();
				}
			}}
		>
			<div
				className={styles.dialog}
				role="dialog"
				aria-modal="true"
				aria-label="Keyboard shortcuts"
				data-testid="shortcuts-overlay"
			>
				<div className={styles.header}>
					<h2 className={styles.title}>Keyboard shortcuts</h2>
					<button
						type="button"
						className={styles.closeButton}
						onClick={onClose}
					>
						Close
					</button>
				</div>
				<ul className={styles.list}>
					{KEYBOARD_SHORTCUTS.map((item) => (
						<li key={item.keys} className={styles.row}>
							<span>{item.description}</span>
							<kbd className={styles.kbd}>{item.keys}</kbd>
						</li>
					))}
				</ul>
			</div>
		</div>
	);
}

/** Maps a pressed key string to its configured shortcut callback, or `null` if unbound. */
function lookupShortcutAction(
	key: string,
	handlers: KeyboardShortcutHandlers,
): (() => void) | null {
	switch (key) {
		case "]":
			return handlers.onNextFile;
		case "[":
			return handlers.onPrevFile;
		case "j":
			return handlers.onNextHunk;
		case "k":
			return handlers.onPrevHunk;
		case "n":
			return handlers.onNextThread;
		case "p":
			return handlers.onPrevThread;
		case "c":
			return handlers.onStartComment;
		case "s":
			return handlers.onSubmit;
		case "r":
			return handlers.onResolveThread;
		case "?":
			return handlers.onToggleHelp;
		default:
			return null;
	}
}

/**
 * Reports whether an event target is an editable field where single-key shortcuts
 * must not fire (such as a `<Composer>` textarea).
 */
function isEditableTarget(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) {
		return false;
	}
	const tag = target.tagName;
	if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
		return true;
	}
	return (
		target.isContentEditable ||
		target.closest("[contenteditable='true']") !== null
	);
}
