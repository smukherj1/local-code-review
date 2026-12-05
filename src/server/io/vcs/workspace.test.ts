import { createHash } from "node:crypto";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { workspaceDataDir } from "./workspace.js";

describe("workspaceDataDir [unit]", () => {
	it("prefers XDG_DATA_HOME when set and non-empty", () => {
		// Setup: compute expected 16-hex SHA-256 hash for a canonical workspace path and pass XDG_DATA_HOME.
		// Expect: returns <XDG_DATA_HOME>/lcr/workspaces/<hash16>.
		const workspace = { path: "/Users/dev/project" };
		const expectedHash = createHash("sha256")
			.update(workspace.path)
			.digest("hex")
			.slice(0, 16);

		const result = workspaceDataDir(
			workspace,
			{
				XDG_DATA_HOME: "/custom/xdg-data",
				HOME: "/home/ignored",
			},
			"linux",
		);

		expect(result).toBe(
			path.join("/custom/xdg-data", "lcr", "workspaces", expectedHash),
		);
	});

	it("falls back to platform defaults when XDG_DATA_HOME is missing or empty", () => {
		// Setup: pass empty or missing XDG_DATA_HOME across linux, darwin, and win32 platforms.
		// Expect: selects ~/.local/share on linux, ~/Library/Application Support on darwin,
		//   and LOCALAPPDATA (or ~/AppData/Local) on win32.
		const workspace = { path: "/repo/app" };
		const expectedHash = createHash("sha256")
			.update(workspace.path)
			.digest("hex")
			.slice(0, 16);

		expect(
			workspaceDataDir(
				workspace,
				{ XDG_DATA_HOME: "", HOME: "/home/alice" },
				"linux",
			),
		).toBe(
			path.join(
				"/home/alice",
				".local",
				"share",
				"lcr",
				"workspaces",
				expectedHash,
			),
		);

		expect(
			workspaceDataDir(workspace, { HOME: "/Users/alice" }, "darwin"),
		).toBe(
			path.join(
				"/Users/alice",
				"Library",
				"Application Support",
				"lcr",
				"workspaces",
				expectedHash,
			),
		);

		expect(
			workspaceDataDir(
				workspace,
				{ LOCALAPPDATA: "C:/Users/alice/AppData/Local", HOME: "/unused" },
				"win32",
			),
		).toBe(
			path.join(
				"C:/Users/alice/AppData/Local",
				"lcr",
				"workspaces",
				expectedHash,
			),
		);

		expect(
			workspaceDataDir(workspace, { USERPROFILE: "C:/Users/bob" }, "win32"),
		).toBe(
			path.join(
				"C:/Users/bob",
				"AppData",
				"Local",
				"lcr",
				"workspaces",
				expectedHash,
			),
		);
	});
});
