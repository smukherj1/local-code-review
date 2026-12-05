import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UiApiError, useDiff, useFile, useReviewState } from "./index.js";

/** Creates a fresh QueryClientProvider wrapper for hook tests. */
function createWrapper() {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
}

describe("UI API hooks [unit]", () => {
	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("fetches diff once and skips automatic refetch until Reload", async () => {
		// Setup: stub global fetch to return a valid DiffResponse.
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
			new Response(
				JSON.stringify({
					base: "aaa",
					snapshot: "bbb",
					diff: { kind: "ok", files: [] },
					conflicts: [],
					positions: {},
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		);

		const { result } = renderHook(() => useDiff(), {
			wrapper: createWrapper(),
		});

		await waitFor(() => expect(result.current.isSuccess).toBe(true));
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(result.current.data?.snapshot).toBe("bbb");

		// Explicit refetch (Reload) triggers a second request.
		fetchSpy.mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					base: "aaa",
					snapshot: "ccc",
					diff: { kind: "ok", files: [] },
					conflicts: [],
					positions: {},
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		);
		await result.current.refetch();
		await waitFor(() => expect(result.current.data?.snapshot).toBe("ccc"));
		expect(fetchSpy).toHaveBeenCalledTimes(2);
	});

	it("disables useFile when snapshot or path is null and fetches when both are present", async () => {
		// Setup: stub global fetch to return a text FileContentResponse.
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
			new Response(JSON.stringify({ kind: "text", text: "hello\n" }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			}),
		);

		const { result: disabledResult } = renderHook(
			() => useFile(null, "a.ts", "work"),
			{ wrapper: createWrapper() },
		);
		expect(disabledResult.current.fetchStatus).toBe("idle");
		expect(fetchSpy).not.toHaveBeenCalled();

		const { result: enabledResult } = renderHook(
			() => useFile("snap1", "a.ts", "work"),
			{ wrapper: createWrapper() },
		);
		await waitFor(() => expect(enabledResult.current.isSuccess).toBe(true));
		expect(enabledResult.current.data).toEqual({
			kind: "text",
			text: "hello\n",
		});
		expect(fetchSpy).toHaveBeenCalledWith(
			"/api/v1/ui/file?snapshot=snap1&path=a.ts&side=work",
			expect.objectContaining({ method: "GET", credentials: "same-origin" }),
		);
	});

	it("preserves structured server ErrorCode on non-2xx responses", async () => {
		// Setup: stub global fetch to return a 401 unauthorized JSON error body.
		vi.spyOn(globalThis, "fetch").mockResolvedValue(
			new Response(
				JSON.stringify({
					error: { code: "unauthorized", message: "Missing or wrong cookie." },
				}),
				{ status: 401, headers: { "Content-Type": "application/json" } },
			),
		);

		const { result } = renderHook(() => useReviewState(), {
			wrapper: createWrapper(),
		});

		await waitFor(() => expect(result.current.isError).toBe(true));
		expect(result.current.error).toBeInstanceOf(UiApiError);
		const apiError = result.current.error as UiApiError;
		expect(apiError.status).toBe(401);
		expect(apiError.code).toBe("unauthorized");
	});
});
