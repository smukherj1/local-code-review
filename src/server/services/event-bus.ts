import type { UiEvent } from "../../shared/index.js";

/**
 * Subscriber callback invoked synchronously when an event is published on `EventBus`.
 *
 * @param event - The invalidation event published after a committed mutation or Watcher trigger.
 */
export type EventListener = (event: UiEvent) => void;

/**
 * In-process publish/subscribe bus carrying small invalidation events to `GET ui/events`
 * SSE streams (DESIGN §5.2).
 */
export interface EventBus {
	/**
	 * Broadcasts `event` to all currently subscribed listeners.
	 *
	 * @param event - Invalidation event to deliver.
	 */
	publish(event: UiEvent): void;

	/**
	 * Registers `listener` to receive future events until the returned unsubscribe callback runs.
	 *
	 * @param listener - Callback invoked for each published `UiEvent`.
	 * @returns Idempotent function that removes `listener`.
	 */
	subscribe(listener: EventListener): () => void;

	/**
	 * Registers `listener` to be called once when `close()` runs during server shutdown.
	 *
	 * @param listener - Callback invoked on shutdown so open SSE streams can exit cleanly.
	 * @returns Idempotent function that removes `listener`.
	 */
	onClose(listener: () => void): () => void;

	/**
	 * Marks the bus closed, invokes all registered close listeners, and clears all subscribers.
	 * Safe to call more than once.
	 */
	close(): void;
}

/**
 * Creates a fresh in-memory `EventBus` for one server instance.
 *
 * @returns An `EventBus` with `publish`, `subscribe`, `onClose`, and `close`.
 */
export function createEventBus(): EventBus {
	const listeners = new Set<EventListener>();
	const closeListeners = new Set<() => void>();
	let closed = false;

	return {
		publish(event: UiEvent): void {
			if (closed) {
				return;
			}
			for (const listener of [...listeners]) {
				listener(event);
			}
		},

		subscribe(listener: EventListener): () => void {
			if (closed) {
				return () => undefined;
			}
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},

		onClose(listener: () => void): () => void {
			if (closed) {
				listener();
				return () => undefined;
			}
			closeListeners.add(listener);
			return () => {
				closeListeners.delete(listener);
			};
		},

		close(): void {
			if (closed) {
				return;
			}
			closed = true;
			listeners.clear();
			for (const listener of [...closeListeners]) {
				listener();
			}
			closeListeners.clear();
		},
	};
}
