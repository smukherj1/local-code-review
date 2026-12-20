import * as vscode from "vscode";
import { resolveWorkspace } from "../store/index.js";
import { LcrController } from "./controller.js";

/**
 * Activates the `lcr` VS Code extension for the first workspace folder inside a git repository.
 *
 * Returns quietly if no workspace folder is open or the folder is not inside a git working tree.
 *
 * @param context - Extension lifecycle context managing subscriptions.
 */
export async function activate(
	context: vscode.ExtensionContext,
): Promise<void> {
	const folder = vscode.workspace.workspaceFolders?.[0];
	if (folder === undefined) {
		return;
	}

	let workspace: Awaited<ReturnType<typeof resolveWorkspace>>;
	try {
		workspace = await resolveWorkspace(folder.uri.fsPath);
	} catch {
		return;
	}

	const controller = new LcrController(workspace);
	context.subscriptions.push(controller);
}

/**
 * Deactivates the extension. All resources are disposed via `context.subscriptions`.
 */
export function deactivate(): void {}
