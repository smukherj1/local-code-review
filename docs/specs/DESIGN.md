# Technical design: lcr — Local Code Review

| | |
|---|---|
| **Status** | Accepted |
| **Date** | 2026-12-20 |
| **Requirements** | [PRD.md](./PRD.md). Requirement ids (S1, E1, C1, K1, …) refer to it. |
| **Vocabulary** | [GLOSSARY.md](../../GLOSSARY.md) |
| **Decisions** | [docs/adr/](../adr/) |

This document specifies the architecture, storage contract, CLI behavior, VS Code extension design, agent skill, and verification strategy for `lcr`.

## 1. Hard constraints

| # | Constraint | Source |
|---|---|---|
| C1 | Never modify the working tree, git index, refs, or object store. Only run read-only `git rev-parse` calls and write inside `<git-dir>/lcr/`. | PRD §4, §8, ADR 0001 |
| C2 | No HTTP server, daemon, database, auth tokens, or outbound network traffic. | PRD §3, §8, ADR 0001 |
| C3 | All writes to `comments.json` are atomic (write temp file in `<git-dir>/lcr/`, then `rename`). | S4, PRD §8 |
| C4 | The VS Code extension declares `extensionKind: ["workspace"]` so it executes where the repo and `<git-dir>` live. | E8, ADR 0002 |
| C5 | `<git-dir>/lcr/comments.json` is the sole cross-component contract between the extension, the CLI, and any future editor integration. | ADR 0001 |

## 2. Architecture overview

```mermaid
flowchart LR
    VSCode["VS Code Extension\n(CommentController on file: & git:,\nfs.watch, Clear commands)"]
    Store[("<git-dir>/lcr/comments.json\n(atomic read/write)")]
    CLI["lcr CLI + SKILL.md\n(list, resolve, clear)"]

    VSCode <-->|"read / write / watch"| Store
    CLI <-->|"read / write"| Store
```

| Component | Responsibility |
|---|---|
| **Store module** | Resolve `<git-dir>` and repo root, validate schema, perform atomic read/write and state transitions on `comments.json`. Shared by both the CLI and extension. |
| **CLI (`lcr`)** | Expose `list`, `resolve`, and `clear` commands over the Store module for agents and terminal users. |
| **VS Code extension** | Register `CommentController` on `file:` and `git:` documents, project Store state to native threads, watch `<git-dir>/lcr/` for external edits, and expose Clear commands. |
| **Agent skill (`skill/SKILL.md`)** | Concise instructions guiding agents through `lcr list`, inspecting pointers, editing code, and `lcr resolve <id>`. |

## 3. Storage contract (`<git-dir>/lcr/comments.json`)

### 3.1 Path resolution

- Discover the workspace's git directory via `git rev-parse --git-dir` and repository root via `git rev-parse --show-toplevel` (resolving relative `--git-dir` output against the working directory).
- Store file path: `<resolved-git-dir>/lcr/comments.json`.
- For linked git worktrees, `git rev-parse --git-dir` returns `.git/worktrees/<name>`, giving automatic worktree isolation (S3).
- When `git rev-parse` fails (not inside a git repository), surface a clear error and exit non-zero (S5).

### 3.2 JSON schema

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

### 3.3 Invariants

- `version`: literal integer `1`. Reject unknown versions with an explicit error.
- `nextId`: positive integer strictly greater than every existing `comment.id`. Reset to `1` when `comments` becomes empty via `clear` (C5).
- `id`: unique positive integer assigned from `nextId` on creation and incremented by `1`.
- `path`: repo-root-relative POSIX path (forward slashes, no leading `/`).
- `side`: `"after"` (working-tree `file:` side) or `"before"` (prior-revision `git:` side).
- `startLine`, `endLine`: 1-based inclusive positive integers with `startLine <= endLine`. Single-line **Comments** have `startLine === endLine`.
- `body`: string containing the reviewer's note.
- `status`: `"open"` or `"resolved"`.

### 3.4 Missing file and atomic writes

- If `<git-dir>/lcr/comments.json` does not exist yet (`ENOENT`), reads treat it as an empty store: `{ "version": 1, "nextId": 1, "comments": [] }`.
- On write, ensure `<git-dir>/lcr/` exists (`mkdir -p`), write the serialized JSON to a uniquely named temp file inside `<git-dir>/lcr/`, and atomically `rename` it over `comments.json`.
- Malformed JSON or schema validation failures are reported as explicit errors and never silently overwritten.

## 4. CLI design (`lcr`)

### 4.1 Commands

| Command | Behavior |
|---|---|
| `lcr list [--all] [--json]` | Lists `"open"` **Comments** by default; `--all` includes `"resolved"`. |
| `lcr resolve <id> [id...]` | Marks each specified **Comment** id as `"resolved"`. Fails non-zero if any id is missing or invalid (no partial writes on unknown id). |
| `lcr clear [--resolved]` | Removes all **Comments**, or only `"resolved"` **Comments** when `--resolved` is passed. Resets `nextId` to `1` when the remaining list is empty. |

### 4.2 Output formats

Plain-text default for `lcr list`:

```text
#1 src/auth.ts:42-48
Check token expiry before refreshing here.

#2 src/api.ts:19 (before)
Why was the retry backoff removed?
```

- Single line (`startLine === endLine`): `<path>:<startLine>` (plus ` (before)` when `side === "before"`).
- Multi-line range (`startLine < endLine`): `<path>:<startLine>-<endLine>` (plus ` (before)` when `side === "before"`).
- Empty result (no matching **Comments**): prints `No open review comments.` and exits `0`.
- `--json`: outputs a JSON array of the matching comment objects (`id`, `path`, `side`, `startLine`, `endLine`, `body`, `status`), or `[]` when empty.

### 4.3 Error handling and exit codes

- Exit `0` on success (including empty `lcr list` and resolving an already-resolved id).
- Exit non-zero with a concise message on stderr when outside a git repo, given invalid flags or non-integer ids, referencing a non-existent comment id, or reading a corrupt/incompatible `comments.json`.

## 5. VS Code extension design

### 5.1 CommentController and URI mapping

- Register a single `CommentController` with a `CommentingRangeProvider` covering:
  - Workspace `file:` documents → `side: "after"`, `path` relative to repo root (POSIX separators).
  - Workspace `git:` documents (VS Code's built-in Source Control diff) with JSON `{ path, ref }` query and no `submoduleOf` inside the repo root:
    - `ref === "~"` or `ref === "HEAD"` → `side: "before"`.
    - `ref === ""` (git index; right pane of staged diff or staged new file) → `side: "after"`.
    - All other refs (commit SHAs, merge conflict stages `~1`/`~2`/`~3`, submodules) → return `[]` (out of scope for v1).
- **Line-number conversion:** Convert between VS Code's 0-based `Range` and the store's 1-based inclusive `startLine`/`endLine`.
- **Verified `git:` URI format & Source Control mapping (VS Code 1.151.1 `vscode.git`):**
  - `toGitUri` constructs `scheme: "git"`, `path: fileUri.path`, `query: JSON.stringify({ path: fileUri.fsPath, ref })` (keys ordered `path`, `ref`; submodules add `submoduleOf`).
  - VS Code matches `CommentThread.uri` to open editors (including diff panes) and Comments-panel reveals via `extUri.isEqual`, which requires exact `query` equality.

| Source Control change | Left / single URI | Right URI |
|---|---|---|
| Unstaged modification (`MODIFIED`) | `git:` `ref: "~"` (`before`) | `file:` (`after`) |
| Staged modification (`INDEX_MODIFIED`) | `git:` `ref: "HEAD"` (`before`) | `git:` `ref: ""` (`after`) |
| Staged rename (`INDEX_RENAMED`) | `git:` original path `ref: "HEAD"` (`before`) | `git:` new path `ref: ""` (`after`) |
| Staged addition (`INDEX_ADDED`) | `git:` `ref: ""` (`after`) | — |
| Unstaged & staged deletion (`DELETED`, `INDEX_DELETED`) | `git:` `ref: "HEAD"` (`before`) | — |
| Untracked (`UNTRACKED`) | `file:` (`after`) | — |

  - `GitFileSystemProvider` resolves `ref: "~"` to `""` (index) if the file is in `indexChanges` and otherwise `"HEAD"`. On a staged deletion (`INDEX_DELETED`), `ref: "~"` fails with `FileNotFound` because the file is absent from the index; `ref: "HEAD"` is required.
- **Target URI selection & dynamic re-attachment (no `comments.json` schema changes needed):**
  - For `side: "before"`: if an open document in `vscode.workspace.textDocuments` matches `path` with `ref` in `{"~", "HEAD"}`, attach the thread to that exact URI. Otherwise default to `ref: "HEAD"` when the working-tree file does not exist (deleted files) and `ref: "~"` when it exists (unstaged modifications).
  - For `side: "after"`: default to `Uri.file(absPath)`. If the comment is created in or only open under a `git:` `ref: ""` document (staged diff right pane / staged addition) with no open `file:` document, attach to that `git:` URI.
  - Listen to `vscode.workspace.onDidOpenTextDocument` and rebind existing threads for the opened document's repo-relative `path` and `side` when the opened URI's `ref` or scheme differs from the thread's current URI, keeping one `CommentThread` per stored `Comment`.

### 5.2 Pure projection and mapping layer

Keep URI parsing/formatting, 0-based/1-based range conversion, path normalization, and store-to-thread reconciliation logic in pure TypeScript modules with no runtime dependency on the `vscode` API so they can be unit-tested directly with Vitest.

### 5.3 Single-comment threads and status

- Set `canReply = false` on every `CommentThread` (single reviewer note per thread).
- Support native inline **Create**, **Edit**, **Delete**, **Resolve**, and **Reopen** commands backed by atomic Store writes.
- Map `status`:
  - `"resolved"` → `CommentThreadState.Resolved` (collapsed).
  - `"open"` → `CommentThreadState.Unresolved` (expanded).
- Use VS Code's built-in **Comments** panel for cross-file listing, jump-to-line navigation, and open/resolved filtering.

### 5.4 Live sync with CLI

- Watch `<git-dir>/lcr/` using Node's `fs.watch` (debounced). VS Code's built-in file watcher is not used because it excludes `.git` by default.
- Handle the case where `<git-dir>/lcr/` does not yet exist when the extension activates (watch `<git-dir>` or create/attach when initialized).
- On change (including atomic `rename` replacement), reload `comments.json` and reconcile active `CommentThread` instances idempotently so threads created, resolved, reopened, or cleared via the CLI update immediately without duplicating or flickering threads.

### 5.5 Commands and remote support

- Contribute `LCR: Clear Resolved Comments` and `LCR: Clear All Comments` to the Command Palette and the Comments panel toolbar.
- Declare `"extensionKind": ["workspace"]` in the extension manifest so it runs on the remote host in Remote-SSH, WSL, and Dev Containers alongside the repo and `<git-dir>`.

## 6. Agent skill (`skill/SKILL.md`)

A concise (~15-line) skill instructing agents:

1. When asked to address review feedback, run `lcr list`.
2. For each item, inspect `path:line` (and `git diff` for `(before)` **Pointers**).
3. Make the requested code changes.
4. Run `lcr resolve <id>` as each item is addressed.

## 7. Testing, verification & packaging

- **Unit tests:**
  - **Store module:** git-dir resolution (including linked worktrees), schema validation, missing-file defaults, atomic write behavior, `nextId` reset on clear, error paths.
  - **CLI (`lcr`):** `list` (default, `--all`, `--json`, empty state, single-line, range, `(before)`), `resolve` (single/multiple/unknown id), `clear` (all vs. `--resolved`, `nextId` reset).
  - **Extension pure logic:** `file:` / `git:` URI mapping, POSIX path normalization, 0-based/1-based line range conversion, idempotent thread reconciliation diffing.
- **Manual E2E in VS Code:** Review an uncommitted diff (unstaged, staged, and deleted files), create `after` and `before` line/range **Comments**, run `lcr list` and `lcr resolve` from a terminal/agent, confirm live collapse in VS Code, and verify reopen, edit, delete, and clear.
- **Verification & packaging:** Wire lint, typecheck, build, and tests into `npm run verify`, plus CLI and `.vsix` packaging scripts.
