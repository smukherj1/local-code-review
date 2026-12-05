import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UI_QUERY_KEYS } from "../api/index.js";
import { useUiEvents } from "./useUiEvents.js";

/** Minimal fake EventSource that records constructed URLs and lets tests dispatch named events. */
class FakeEventSource {
	static instances: FakeEventSource[] = [];

	readonly url: string;
	closed = false;
	private readonly listeners = new Map<string, Set<EventListener>>();

	constructor(url: string) {
		this.url = url;
		FakeEventSource.instances.push(this);
	}

	addEventListener(type: string, listener: EventListener): void {
		let set = this.listeners.get(type);
		if (set === undefined) {
			set = new Set();
			this.listeners.set(type, set);
		}
		set.add(listener);
	}

	removeEventListener(type: string, listener: EventListener): void {
		this.listeners.get(type)?.delete(listener);
	}

	close(): void {
		this.closed = true;
	}

	emit(type: string, data: unknown): void {
		const event = new MessageEvent(type, { data: JSON.stringify(data) });
		for (const listener of this.listeners.get(type) ?? []) {
			listener(event);
		}
	}
}

/** Test harness component that mounts `useUiEvents`. */
function EventsHarness({ onDiskChanged }: { onDiskChanged?: () => void }) {
	useUiEvents({ onDiskChanged });
	return null;
}

describe("useUiEvents [unit]", () => {
	beforeEach(() => {
		FakeEventSource.instances = [];
		vi.stubGlobal("EventSource", FakeEventSource);
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("invalidates review state on thread-changed, review-changed, and drafts-changed, but not on disk-changed", () => {
		// Setup: a QueryClient with spied invalidateQueries and a fake EventSource.
		// Action: emit disk-changed, then thread-changed, then review-changed, then drafts-changed.
		// Expect: disk-changed does not invalidate any query (and invokes onDiskChanged);
		// the other three events each invalidate UI_QUERY_KEYS.reviewState; unmount closes EventSource.
		const queryClient = new QueryClient();
		const invalidateSpy = vi
			.spyOn(queryClient, "invalidateQueries")
			.mockResolvedValue();
		const onDiskChanged = vi.fn();

		const wrapper = ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
		);

		const { unmount } = render(
			<EventsHarness onDiskChanged={onDiskChanged} />,
			{ wrapper },
		);

		expect(FakeEventSource.instances).toHaveLength(1);
		const source = FakeEventSource.instances[0];
		expect(source?.url).toBe("/api/v1/ui/events");

		source?.emit("disk-changed", { type: "disk-changed" });
		expect(invalidateSpy).not.toHaveBeenCalled();
		expect(onDiskChanged).toHaveBeenCalledTimes(1);

		source?.emit("thread-changed", { type: "thread-changed", id: 7 });
		expect(invalidateSpy).toHaveBeenCalledTimes(1);
		expect(invalidateSpy).toHaveBeenLastCalledWith({
			queryKey: UI_QUERY_KEYS.reviewState,
		});

		source?.emit("review-changed", { type: "review-changed" });
		expect(invalidateSpy).toHaveBeenCalledTimes(2);

		source?.emit("drafts-changed", { type: "drafts-changed" });
		expect(invalidateSpy).toHaveBeenCalledTimes(3);

		unmount();
		expect(source?.closed).toBe(true);
	});
});
