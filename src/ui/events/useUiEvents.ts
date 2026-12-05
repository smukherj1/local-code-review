import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { API_PREFIX } from "../../shared/index.js";
import { UI_QUERY_KEYS } from "../api/index.js";

/** SSE endpoint streaming `UiEvent` invalidations from the server. */
const UI_EVENTS_URL = `${API_PREFIX}/ui/events`;

/** Event types that invalidate the Reviewer state query (`GET ui/state`). */
const STATE_INVALIDATING_EVENTS = [
	"review-changed",
	"thread-changed",
	"drafts-changed",
] as const;

/** Options for `useUiEvents`. */
export type UseUiEventsOptions = {
	/** Optional callback invoked when the server reports a `"disk-changed"` event. */
	readonly onDiskChanged?: () => void;
};

/**
 * Opens one `EventSource` against `GET /api/v1/ui/events` and maps server events to
 * TanStack Query invalidations (DESIGN §7).
 *
 * - `"review-changed"`, `"thread-changed"`, and `"drafts-changed"` invalidate `UI_QUERY_KEYS.reviewState`.
 * - `"disk-changed"` never invalidates queries (the diff stays frozen until Reload); it invokes
 *   `options.onDiskChanged` if provided.
 *
 * Side effect: opens and maintains a browser `EventSource` connection until unmount.
 *
 * @param options - Optional callbacks for non-invalidating events such as `"disk-changed"`.
 */
export function useUiEvents(options?: UseUiEventsOptions): void {
	const queryClient = useQueryClient();
	const onDiskChangedRef = useRef(options?.onDiskChanged);
	onDiskChangedRef.current = options?.onDiskChanged;

	useEffect(() => {
		// Guard for environments where EventSource is unavailable.
		if (typeof EventSource === "undefined") {
			return;
		}

		const source = new EventSource(UI_EVENTS_URL);

		const invalidateState = (): void => {
			void queryClient.invalidateQueries({
				queryKey: UI_QUERY_KEYS.reviewState,
			});
		};

		const handleDiskChanged = (): void => {
			onDiskChangedRef.current?.();
		};

		for (const eventType of STATE_INVALIDATING_EVENTS) {
			source.addEventListener(eventType, invalidateState);
		}
		source.addEventListener("disk-changed", handleDiskChanged);

		return () => {
			for (const eventType of STATE_INVALIDATING_EVENTS) {
				source.removeEventListener(eventType, invalidateState);
			}
			source.removeEventListener("disk-changed", handleDiskChanged);
			source.close();
		};
	}, [queryClient]);
}
