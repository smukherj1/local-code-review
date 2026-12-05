import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiffResponse } from "../../shared/index.js";
import { useDiff } from "../api/index.js";
import { useUiEvents } from "../events/index.js";
import { ReloadBanner } from "./ReloadBanner.js";

/** Minimal fake EventSource allowing unit tests to dispatch SSE events synchronously. */
class FakeEventSource {
	static instances: FakeEventSource[] = [];

	private readonly listeners = new Map<string, Set<EventListener>>();

	constructor(_url: string) {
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
		// No-op in unit test fake.
	}

	emit(type: string, data: unknown): void {
		const event = new MessageEvent(type, { data: JSON.stringify(data) });
		for (const listener of this.listeners.get(type) ?? []) {
			listener(event);
		}
	}
}

/** Builds a minimal `DiffResponse` fixture with a given snapshot id. */
function makeDiff(snapshot: string): DiffResponse {
	return {
		base: "a".repeat(40),
		snapshot,
		diff: { kind: "ok", files: [] },
		conflicts: [],
		untrackedOverflow: false,
		positions: {},
	};
}

/** Harness wiring `useUiEvents`, `useDiff`, and `<ReloadBanner>` just like `App`. */
function ReloadHarness() {
	const [diskChanged, setDiskChanged] = useState(false);
	useUiEvents({ onDiskChanged: () => setDiskChanged(true) });
	const diffQuery = useDiff();

	const handleReload = (): void => {
		setDiskChanged(false);
		void diffQuery.refetch();
	};

	return (
		<div>
			<span data-testid="snapshot">
				{diffQuery.data?.snapshot ?? "loading"}
			</span>
			<ReloadBanner
				visible={diskChanged}
				isReloading={diffQuery.isFetching}
				onReload={handleReload}
			/>
		</div>
	);
}

describe("ReloadBanner [unit]", () => {
	beforeEach(() => {
		FakeEventSource.instances = [];
		vi.stubGlobal("EventSource", FakeEventSource);
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("shows on disk-changed, hides and refetches on Reload, and reappears if an event arrives during the refetch", async () => {
		// Setup: mount ReloadHarness with a controlled fetch mock (first diff resolves immediately,
		//   second diff is deferred so we can emit disk-changed while the refetch is in flight).
		// Action:
		//   1. Emit disk-changed -> expect banner visible, no automatic refetch.
		//   2. Click Reload -> expect banner hidden immediately and second diff fetch started.
		//   3. Emit disk-changed before second diff resolves -> expect banner reappears.
		//   4. Resolve second diff -> expect snapshot updates and banner stays visible.
		let resolveSecondDiff: ((value: Response) => void) | null = null;
		let fetchCount = 0;

		const fetchMock = vi.fn(() => {
			fetchCount += 1;
			if (fetchCount === 1) {
				return Promise.resolve(
					new Response(JSON.stringify(makeDiff("snap-1")), {
						status: 200,
						headers: { "content-type": "application/json" },
					}),
				);
			}
			return new Promise<Response>((resolve) => {
				resolveSecondDiff = resolve;
			});
		});
		vi.stubGlobal("fetch", fetchMock);

		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		});

		render(
			<QueryClientProvider client={queryClient}>
				<ReloadHarness />
			</QueryClientProvider>,
		);

		await waitFor(() => {
			expect(screen.getByTestId("snapshot").textContent).toBe("snap-1");
		});
		expect(screen.queryByTestId("reload-banner")).toBeNull();
		expect(fetchMock).toHaveBeenCalledTimes(1);

		const source = FakeEventSource.instances[0];
		expect(source).toBeDefined();

		// 1. disk-changed shows the banner without automatically refetching the diff.
		act(() => {
			source?.emit("disk-changed", { type: "disk-changed" });
		});
		expect(screen.getByTestId("reload-banner")).toBeTruthy();
		expect(screen.getByText("Files changed on disk.")).toBeTruthy();
		expect(fetchMock).toHaveBeenCalledTimes(1);

		// 2. Clicking Reload clears the banner before starting the refetch.
		fireEvent.click(screen.getByRole("button", { name: "Reload" }));
		expect(screen.queryByTestId("reload-banner")).toBeNull();
		await waitFor(() => {
			expect(fetchMock).toHaveBeenCalledTimes(2);
		});

		// 3. A disk-changed event arriving mid-refetch brings the banner back.
		act(() => {
			source?.emit("disk-changed", { type: "disk-changed" });
		});
		expect(screen.getByTestId("reload-banner")).toBeTruthy();
		const reloadingBtn = screen.getByRole("button", { name: "Reloading…" });
		expect((reloadingBtn as HTMLButtonElement).disabled).toBe(true);

		// 4. Resolving the refetch updates the snapshot and keeps the banner visible for the new change.
		await act(async () => {
			resolveSecondDiff?.(
				new Response(JSON.stringify(makeDiff("snap-2")), {
					status: 200,
					headers: { "content-type": "application/json" },
				}),
			);
		});
		await waitFor(() => {
			expect(screen.getByTestId("snapshot").textContent).toBe("snap-2");
		});
		expect(screen.getByTestId("reload-banner")).toBeTruthy();
		const readyBtn = screen.getByRole("button", { name: "Reload" });
		expect((readyBtn as HTMLButtonElement).disabled).toBe(false);
	});
});
