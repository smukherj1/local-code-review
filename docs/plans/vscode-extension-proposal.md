# Local Code Review — Simplified VS Code Proposal

**Status:** Aligned — ready to execute next steps  
**Scope note:** All existing `lcr` implementation and specs (HTTP server, SQLite, web UI, snapshots, drafts/submissions, auth) are treated as disposable and replaced by this design.

## 1. Core Value Proposition & Workflow

Allow a human reviewer to leave inline comments on an agent's changes directly in the diff UI they already review in (VS Code), then hand those comments off to the agent with minimal code pointers.

### End-to-End Loop
1. **Agent works** — edits files in the working tree and tells the reviewer it is done.
2. **Reviewer reviews** — opens the uncommitted changes in VS Code's built-in Source Control diff (or any workspace file) and leaves inline line/range comments.
3. **Reviewer hands off** — goes to the agent (existing or fresh session) and asks it to address the review comments.
4. **Agent reads & acts** — runs `lcr list` to get minimal pointers + comment text, inspects the code, makes edits, and runs `lcr resolve <id>` as each item is addressed.
5. **Reviewer verifies** — sees resolved comments collapsed in VS Code, reopens or leaves new comments if another round is needed, and clears comments when satisfied.

### Deliberate Simplifications
- **Turn-based, not live:** Reviews happen after the agent finishes a pass, not concurrently while the agent is editing. No snapshot freezing or anchor relocation is needed.
- **No server, database, or auth:** The editor extension and CLI share a single JSON file on disk.
- **No Draft/Submit state machine:** Because handoff is manual (telling the agent to run `lcr list`), saving a comment never prematurely triggers the agent.
- **No custom diff viewer or sidebar tree:** Commenting attaches directly to VS Code's built-in diff/editor views and native Comments panel.
- **No threaded conversations:** Each comment is a single note (`canReply = false`); the agent responds in its own chat.

---

## 2. Architecture Overview

The entire system consists of three small components sharing one file on disk:

```mermaid
flowchart LR
    VSCode["VS Code Extension\n(CommentController on file: & git:,\nfs.watch, Clear commands)"]
    Store[("<git-dir>/lcr/comments.json\n(atomic read/write)")]
    CLI["lcr CLI + SKILL.md\n(list, resolve, clear)"]

    VSCode <-->|"read / write / watch"| Store
    CLI <-->|"read / write"| Store
```

### Why `<git-dir>/lcr/comments.json`
Resolving the storage path via `git rev-parse --git-dir`:
- **Zero lifecycle overhead:** No daemon to start, stop, lock, or version-match.
- **Git-clean & worktree-isolated:** Lives inside `.git/` (or `.git/worktrees/<name>/`), so it never appears in `git status` or diffs and never collides across worktrees.
- **Sandbox & Remote-SSH friendly:** Workspace-scoped agent sandboxes (without localhost networking or home-directory access) and remote workspaces can read and write it directly.
- **Editor-agnostic:** Any other editor integration can share the exact same file format without an HTTP API.

---

## 3. Storage Format

**Location:** `<git-dir>/lcr/comments.json`  
**Writes:** Atomic temp-file + `rename` in `<git-dir>/lcr/` so neither the CLI nor the extension ever observes a partial write.

```json
{
  "version": 1,
  "nextId": 3,
  "comments": [
    {
      "id": 1,
      "path": "src/auth.ts",
      "side": "after",
      "startLine": 42,
      "endLine": 48,
      "body": "Check token expiry before refreshing here.",
      "status": "open"
    },
    {
      "id": 2,
      "path": "src/api.ts",
      "side": "before",
      "startLine": 19,
      "endLine": 19,
      "body": "Why was the retry backoff removed?",
      "status": "open"
    }
  ]
}
```

- `path`: Repo-root-relative POSIX path.
- `side`: `"after"` (working-tree `file:` side) or `"before"` (left/old `git:` side of a diff).
- `startLine`, `endLine`: 1-based inclusive line numbers.
- `status`: `"open"` or `"resolved"`.

---

## 4. Agent CLI & Minimal Pointers

### Commands
- **`lcr list [--all] [--json]`**
  - Lists `"open"` comments by default (`--all` includes `"resolved"`).
  - Plain-text default optimized for minimal agent context:
    ```text
    #1 src/auth.ts:42-48
    Check token expiry before refreshing here.

    #2 src/api.ts:19 (before)
    Why was the retry backoff removed?
    ```
  - Pointer format:
    - Single line: `path:line` (or `path:line (before)`).
    - Multi-line range: `path:start-end` (or `path:start-end (before)`).
    - No embedded code snippets—the agent already has direct access to workspace files and `git diff`.
  - When there are no matching comments, prints `No open review comments.` and exits `0`.
- **`lcr resolve <id> [id...]`**
  - Marks one or more comments `"resolved"`.
- **`lcr clear [--resolved]`**
  - Deletes all comments (or only `"resolved"` comments). Resets `nextId` to `1` when the list becomes empty.

### Agent Skill (`skill/SKILL.md`)
A concise (~15-line) skill instructing agents: when asked to address review feedback, run `lcr list`, inspect each `path:line` (and `git diff` for `(before)` pointers), make the requested changes, and run `lcr resolve <id>` as each item is addressed.

---

## 5. VS Code Extension Design

- **Commenting surface:** Register a `CommentController` with a `CommentingRangeProvider` on:
  - Workspace `file:` documents → `side: "after"`
  - Workspace `git:` documents (VS Code's built-in Source Control diff) → `side: "before"`
- **Single-comment threads:** Each gutter thread holds one reviewer comment (`canReply = false`). Supports native inline **Create**, **Edit**, **Delete**, **Resolve**, and **Reopen**.
- **Resolved state:** Maps directly to `CommentThreadState.Resolved` (collapsed) and `CommentThreadState.Unresolved` (expanded).
- **Cross-file navigation:** Uses VS Code's built-in **Comments** panel (lists all comments, jumps to file/line on click, filters open vs. resolved). No custom sidebar view needed.
- **Live sync with CLI:** Watches `<git-dir>/lcr/` using Node's `fs.watch` (debounced), since VS Code's built-in file watcher excludes `.git` by default. When an agent runs `lcr resolve <id>`, the thread collapses immediately in VS Code.
- **Cleanup commands:** Expose `LCR: Clear Resolved Comments` and `LCR: Clear All Comments` in the Command Palette and Comments panel toolbar.
- **Remote workspaces:** Declare `extensionKind: ["workspace"]` so the extension runs where the repo and `<git-dir>` live (Remote-SSH, WSL, Dev Containers).

---

## 6. Aligned Decisions

| Decision | Choice |
|---|---|
| **Primary UI & diff type** | VS Code (and compatible forks); uncommitted working-tree changes via VS Code's built-in Source Control diff. |
| **Post-address lifecycle** | Lightweight resolve (`open` / `resolved`): agent runs `lcr resolve <id>`, `lcr list` returns open comments, resolved threads collapse in VS Code until verified/cleared. |
| **Deleted / before-side pointers** | Minimal `path:line (before)` / `path:start-end (before)` with no embedded code snippets. |
| **Comment scopes (v1)** | Line and multi-line range comments only (no file-level or general/workspace comments). |
| **Agent handoff (v1)** | Strictly `lcr list` via CLI—works identically for existing and fresh agent sessions without requiring any listener or notification mechanism. |

---

## 7. Technical Detail to Verify First

- **VS Code `git:` URI query format (verified against VS Code 1.151.1):**
  - `toGitUri` produces `scheme: "git"`, `path: fileUri.path`, `query: JSON.stringify({ path: fileUri.fsPath, ref })` (with `submoduleOf` added for submodules).
  - Unstaged diffs use `ref: "~"` (`before`) vs. `file:` (`after`); staged diffs use `ref: "HEAD"` (`before`) vs. `ref: ""` (`after`, git index); staged additions use `ref: ""` (`after`); unstaged and staged deletions use `ref: "HEAD"` (`before`, since `ref: "~"` fails with `FileNotFound` on staged deletions).
  - VS Code matches `CommentThread.uri` via `extUri.isEqual`, which requires exact `query` equality. The extension therefore selects default refs based on working-tree existence and rebinds threads on `onDidOpenTextDocument` without changing `comments.json`. See [DESIGN.md §5.1](../specs/DESIGN.md#51-commentcontroller-and-uri-mapping) for the full table and rules.

---

## 8. E2E Test Cases to Cover

Run against a real VS Code instance (Extension Development Host / Extension Host integration harness) and the built `dist/lcr.js` CLI in a throwaway git repository:

1. **Activation & menu wiring (smoke)**
   - Activates cleanly inside a git repo and stays quiet (no errors) in a non-git folder.
   - Registers all `lcr.*` commands declared in `package.json`.
   - Clicking the gutter `+` on a supported line opens a draft comment box showing the inline **Add Comment** button (`comments/commentThread/context` with `commentThreadIsEmpty` and `group: "inline"`).
2. **Comment creation & CLI pointers (unstaged diff)**
   - Single-line `after` comment (`file:` side) → `lcr list` prints `#<id> <path>:<line>`.
   - Multi-line range `after` comment → `lcr list` prints `#<id> <path>:<start>-<end>`.
   - Single-line and multi-line `before` comments (`git:` `ref: "~"`) → `lcr list` prints `#<id> <path>:<line> (before)` / `#<id> <path>:<start>-<end> (before)`.
   - `lcr list --json` matches the stored objects (`id`, `path`, `side`, `startLine`, `endLine`, `body`, `status`).
   - `git status` remains clean (all state lives in `<git-dir>/lcr/comments.json`).
3. **Staged, deleted, untracked & out-of-scope URIs**
   - Staged modification (`git:` `ref: "HEAD"` left, `git:` `ref: ""` right): creating comments works on both panes, and existing comments dynamically rebind when switching between unstaged and staged diffs without duplicating threads.
   - Unstaged and staged deletions (`git:` `ref: "HEAD"`): creating and viewing `before` comments works without `FileNotFound`.
   - Staged addition (`git:` `ref: ""`) and untracked file (`file:`): creating and viewing `after` comments works.
   - Out-of-scope URIs (outside repo root, commit-SHA `git:` refs, submodules): no commenting ranges offered.
4. **Live sync (CLI → VS Code via `fs.watch`)**
   - Watcher attaches even when `<git-dir>/lcr/` does not exist at activation time.
   - `lcr resolve <id>` collapses the corresponding thread live in VS Code (state `Resolved`), removes it from `lcr list`, and retains it in `lcr list --all`.
   - `lcr clear --resolved` removes only resolved threads in VS Code while leaving open threads intact.
   - `lcr clear` removes all threads in VS Code and resets `nextId` to `1` (confirmed on the next created comment).
5. **Inline thread lifecycle (VS Code UI → Store → CLI)**
   - Existing threads have `canReply = false` (no reply input box).
   - **Resolve** and **Reopen** buttons in the thread title bar toggle thread collapse state and persist to `comments.json` (`lcr list` / `lcr list --all`).
   - **Edit → Save** persists the updated body and exits edit mode; **Edit → Cancel** restores the previously saved body and leaves `comments.json` unchanged.
   - **Delete** removes the thread and deletes the comment from `comments.json`.
   - **LCR: Clear Resolved Comments** and **LCR: Clear All Comments** work from both the **Comments** panel toolbar and the Command Palette.
6. **Persistence, navigation & worktree isolation**
   - Reloading the VS Code window re-hydrates all comments with their persisted `open` (expanded) / `resolved` (collapsed) states.
   - Clicking an entry in VS Code's built-in **Comments** panel opens and focuses the matching file/diff and line range.
   - Two linked git worktrees opened in separate windows isolate their `<git-dir>/lcr/comments.json` stores (no cross-worktree leakage).

---

## 9. Next Steps

1. ~~**Rewrite domain specs & clean up old plans:**~~ *(Done)*
   - Replace `docs/specs/PRD.md`, `docs/specs/DESIGN.md`, `GLOSSARY.md`, and `docs/adr/` to reflect the simplified file-backed VS Code + CLI architecture (and remove `docs/specs/API.md`, `docs/plans/simplifications.md`, and `docs/plans/simplifications-impl-plan.md`).
2. ~~**Spike VS Code `git:` URI handling:**~~ *(Done)*
   - Confirm `CommentingRangeProvider` and `CommentThread` re-attachment on `git:` URIs for unstaged, staged, and deleted files.
3. ~~**Build the clean-slate implementation (replacing existing `src/`):**~~ *(Done)*
   - **Store module:** git-dir discovery, schema validation, atomic read/write of `comments.json`.
   - **CLI (`lcr`):** `list`, `resolve`, `clear` + unit tests.
   - **VS Code extension:** `CommentController`, `file:`/`git:` mapping, `fs.watch` sync, clear commands + unit tests for pure projection/mapping logic.
   - **Agent skill:** minimal `skill/SKILL.md`.
4. **End-to-end verification in VS Code:**
   - Execute the E2E test cases in [§8](#8-e2e-test-cases-to-cover) (automating against the VS Code Extension Host where feasible, plus manual UI verification for menu buttons and diff/panel interactions).
5. **Tooling & packaging:**
   - Wire lint, typecheck, build, and tests into `npm run verify`, plus CLI and `.vsix` packaging scripts.
