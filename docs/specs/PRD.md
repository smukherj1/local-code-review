# PRD: lcr — Local Code Review

| | |
|---|---|
| **Status** | Accepted |
| **Date** | 2026-12-20 |
| **Scope** | v1 — simplified file-backed VS Code extension, CLI, and agent skill. |
| **Vocabulary** | [GLOSSARY.md](../../GLOSSARY.md). Capitalised terms (**Workspace**, **Comment**, **Pointer**, …) are used as defined there. |
| **Decisions** | [docs/adr/](../adr/) |
| **Technical design** | [DESIGN.md](./DESIGN.md) |

## 1. Summary

`lcr` lets a human **Reviewer** leave inline **Comments** directly inside VS Code's built-in Source Control diff (or any workspace file) and hand them off to a coding agent (**Author**) with minimal **Pointers**. Both the VS Code extension and the `lcr` CLI read and write a single JSON file inside `<git-dir>/lcr/`, with no server, database, authentication, or custom UI ([ADR 0001](../adr/0001-shared-json-file-in-git-dir.md), [ADR 0002](../adr/0002-native-vscode-comment-controller.md)).

## 2. Problem

When reviewing an agent's uncommitted changes in a local repository, developers currently face poor trade-offs:

- typing prose feedback into chat ("in the second function of `foo.ts`, rename…") loses precise line anchoring and mixes unrelated items together;
- opening a hosted PR just to review locally is slow, forces commits, and leaves the machine;
- running a separate local web server, database, and custom diff viewer duplicates what the editor already provides and adds lifecycle and sandbox friction.

Reviewers need lightweight inline **Comments** inside the editor they already review in, paired with minimal, agent-agnostic handoff pointers.

## 3. Goals

1. **Inline commenting inside VS Code's built-in diff and editors** on both **After** (working tree) and **Before** (prior git revision) **Sides**, using native cross-file navigation.
2. **Minimal agent pointers** via `lcr list` and `lcr resolve`, keeping agent context small by pointing to files and **Line Ranges** without embedding code snippets.
3. **Zero lifecycle overhead** — no daemon, port, database, or auth tokens; git-clean, worktree-isolated, sandbox-friendly, and Remote-SSH compatible.
4. **Local-only and non-destructive** — never modifies the working tree, git index, refs, or object store, and makes zero outbound network calls.

## 4. Non-goals

- **Modifying code or git history.** `lcr` never stages, unstages, discards, commits, edits files, or applies suggestions.
- **Live concurrent editing.** Reviews are turn-based after an agent finishes a pass; snapshot freezing and anchor relocation are out of scope ([ADR 0003](../adr/0003-turn-based-single-note-comments.md)).
- **Draft/Submit batching.** Because handoff is manual, saving a **Comment** never prematurely triggers an agent.
- **Threaded conversations.** Each **Comment** is a single note; the **Author** responds in its own chat session.
- **Custom diff viewer, sidebar tree, or standalone web UI.** Native VS Code diff views and the Comments panel cover these needs.
- **File-level or workspace-level Comments (v1).** Only single-line and multi-line **Line Ranges** are supported.
- **Hosted collaboration or forge integration.** No accounts, sharing, or GitHub/GitLab integration.

## 5. Participants

| Role | Who | Capabilities |
|---|---|---|
| **Reviewer** | Human in VS Code | Create, edit, delete, resolve, reopen, and clear **Comments** inline or from the Comments panel. |
| **Author** | Coding agent (or human) via `lcr` CLI | List **Open** (or all) **Comments** by **Pointer**, inspect files/`git diff`, edit code outside `lcr`, and mark **Comments** **Resolved** (or clear them). |

## 6. Core user journey

1. **Agent works** — edits files in the **Workspace** and notifies the **Reviewer** it is done.
2. **Reviewer reviews** — opens uncommitted changes in VS Code's built-in Source Control diff (or any workspace file) and leaves inline line/range **Comments** on the **After** or **Before** **Side**.
3. **Reviewer hands off** — asks the agent (existing or fresh session) to address the review comments.
4. **Author reads & acts** — runs `lcr list` to obtain minimal **Pointers** and comment bodies, inspects each location (and `git diff` for **Before** **Pointers**), makes edits, and runs `lcr resolve <id>` as each item is addressed.
5. **Reviewer verifies** — sees **Resolved** **Comments** collapse live in VS Code, reopens or leaves new **Comments** for another pass, and clears **Comments** when satisfied.

## 7. Functional requirements

### 7.1 Workspace & Storage

- **S1.** Resolve the repository's git directory via `git rev-parse --git-dir` (and top-level working tree via `git rev-parse --show-toplevel`).
- **S2.** Store all review state in `<git-dir>/lcr/comments.json`.
- **S3.** Each linked git worktree is an isolated **Workspace** because its `<git-dir>` resolves to `.git/worktrees/<name>/`.
- **S4.** Write updates atomically (temp file + rename inside `<git-dir>/lcr/`) so neither the CLI nor the extension observes partial writes.
- **S5.** Outside a git repository, CLI commands fail with a clear error message and non-zero exit code.

### 7.2 VS Code Extension

- **E1.** Attach commenting to workspace working-tree files (**After** **Side**) and VS Code's built-in Source Control diff prior-revision documents (**Before** **Side**).
- **E2.** Each thread holds exactly one reviewer **Comment** with replies disabled (`canReply = false`).
- **E3.** Support native inline **Create**, **Edit**, **Delete**, **Resolve**, and **Reopen** actions on **Comments**.
- **E4.** Map **Status** directly to native thread state: **Resolved** collapses the thread; **Open** expands it.
- **E5.** Use VS Code's built-in **Comments** panel for cross-file navigation, jump-to-line, and open/resolved filtering.
- **E6.** Sync live with external CLI updates (e.g., `lcr resolve <id>`, `lcr clear`) by watching `<git-dir>/lcr/` directly so threads update immediately.
- **E7.** Expose `LCR: Clear Resolved Comments` and `LCR: Clear All Comments` commands in the Command Palette and the Comments panel toolbar.
- **E8.** Declare `extensionKind: ["workspace"]` so the extension executes alongside the repository and `<git-dir>` in Remote-SSH, WSL, and Dev Containers.

### 7.3 Agent CLI

- **C1.** `lcr list [--all] [--json]` lists **Open** **Comments** by default; `--all` includes **Resolved** **Comments**.
- **C2.** Default plain-text output prints each item's id, minimal **Pointer**, and body with no embedded code snippets:
  - Single line: `path:line` (or `path:line (before)`).
  - Multi-line range: `path:start-end` (or `path:start-end (before)`).
- **C3.** When no **Comments** match `lcr list`, print `No open review comments.` (in plain-text mode) and exit `0`.
- **C4.** `lcr resolve <id> [id...]` marks one or more **Comments** **Resolved**.
- **C5.** `lcr clear [--resolved]` deletes all **Comments**, or only **Resolved** **Comments** when `--resolved` is passed. Reset `nextId` to `1` whenever the list becomes empty.
- **C6.** Invalid arguments, unknown comment IDs, malformed storage files, or running outside a git repository exit non-zero with a clear diagnostic on stderr.

### 7.4 Agent Skill

- **K1.** Ship a concise `skill/SKILL.md` (~15 lines) teaching agents the review loop: run `lcr list`, inspect each `path:line` (and `git diff` for `(before)` **Pointers**), apply edits, and run `lcr resolve <id>` as each item is addressed.
- **K2.** Work identically across existing and fresh agent sessions without requiring any running listener or push notification.

## 8. Non-functional requirements

- **Local-only:** Zero outbound network calls and no localhost ports.
- **Non-destructive:** Never writes to the working tree, git index, refs, or object store; only manages `<git-dir>/lcr/`.
- **Sandbox & remote compatibility:** Works in workspace-scoped agent sandboxes (without localhost networking or home-directory access) and remote VS Code workspaces.
- **Durability & consistency:** Atomic temp-file + rename writes prevent corrupt or truncated reads between concurrent CLI and editor processes.

## 9. Future considerations

- **Additional editor integrations:** Any editor (e.g., Neovim, Zed, JetBrains) can participate in the same workflow by reading and writing `<git-dir>/lcr/comments.json` directly.
- **File-level and workspace-level Comments:** Deferred until line-range review is proven in daily use.
