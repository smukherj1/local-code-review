# VS Code Extension Frontend — Architecture Proposal

**Status:** Proposal — under evaluation (open decisions in §6; simplification implementation will pause once they are resolved; revised with review findings across §4 and §6)
**Domain specs:** [PRD](../specs/PRD.md) · [DESIGN](../specs/DESIGN.md) · [API](../specs/API.md) · [GLOSSARY](../../GLOSSARY.md)
**Related plans:** [UI Design Simplification](./simplifications.md) · [Simplification implementation plan](./simplifications-impl-plan.md)

## 1. Motivation

The current `lcr` design calls for a standalone React web UI (`src/ui/`) with a custom virtualized diff viewer, Shiki syntax highlighting, file tree sidebar, fuzzy finder, and keyboard navigation. After the old UI cleanup, most of this is still to be built (per [simplifications.md](./simplifications.md)). Building and maintaining a high-quality diff/code viewer in the browser is the largest remaining piece of the MVP, and even when complete, a web UI cannot provide editor-native language intelligence (go-to-definition, find references, type hovers, diagnostics).

An alternative approach is to build a **VS Code extension** as the Reviewer UI instead of (or alongside) the web UI:
- Leverage VS Code's built-in unified/split diff viewer, file navigation (`Cmd+P`), syntax highlighting, and **full LSP** on the working-tree side.
- Reuse the already-implemented `lcr` backend (`src/server/`) and agent interface (`src/cli/` + `skill/SKILL.md`) for review lifecycle, Drafts/Submission, anchor relocation, SQLite persistence, and agent reads/writes.

### Editor Feasibility

| Editor | Feasible as an extension? | Notes |
|---|---|---|
| **VS Code (and forks: Cursor, Windsurf, etc.)** | **Yes** | First-class `CommentController`, `CommentingRangeProvider`, `TextDocumentContentProvider`, `vscode.diff`, and `TreeDataProvider` APIs (the same primitives used by the official GitHub Pull Requests extension). |
| **Zed** | **No (not today)** | Zed's extension API is currently headless (LSPs, MCP servers, themes, grammars, slash commands) and does not expose UI primitives or hooks to inject inline comment threads into its native multibuffer diff viewer. |
| **Neovim** | **Possible later** | Extmarks, floating windows, and Lua plugins could talk to the same `lcr` HTTP API, but this would be a separate frontend. |

> **Implication:** Choosing a VS Code extension as the primary UI works cleanly for VS Code and its forks, but does **not** cover Zed. Supporting Zed or other editors still requires either keeping the browser web UI as a universal fallback or waiting for Zed to expose UI extension APIs.

---

## 2. Architecture Overview

Because `src/server/` and `src/cli/` are already cleanly separated from `src/ui/` behind the local HTTP API, the VS Code extension can act as a Reviewer frontend talking to the exact same `lcr` core:

```mermaid
flowchart LR
    subgraph VSCode["VS Code Extension (Reviewer UI)"]
        Tree["Sidebar TreeDataProvider\n(Changed files, Commented, Workspace Threads)"]
        BaseDoc["TextDocumentContentProvider\n(lcr-base: pinned Base)"]
        Diff["Built-in vscode.diff\n(lcr-base: ↔ file:// with full LSP)"]
        Comments["CommentController\n(Line & range threads on both sides)"]
    end

    subgraph Core["Existing lcr Core (Reused)"]
        Server["lcr Server\n(ReviewService, SQLite, Git snapshots, Anchor relocation)"]
        CLI["lcr agent CLI + SKILL.md\n(pending, show, comment, resolve, reopen)"]
    end

    VSCode <-->|"Reviewer API (/api/v1/ui/* or in-process)"| Server
    CLI <-->|"Author API (/api/v1/agent/*, bearer token)"| Server
```

### Server Lifecycle Options

There are two ways to wire the extension to `lcr`'s backend:

| Option | How it works | Pros | Cons |
|---|---|---|---|
| **Option A: External `lcr` server (Recommended)** | Extension connects to the running Workspace server via `server.json` (and can auto-spawn `lcr server start --no-open-browser` on demand). | Reuses `src/server/` and `src/cli/` with no architectural changes to review logic; allows a browser UI or Neovim plugin to share the same daemon; works unchanged under Remote-SSH / WSL / Dev Containers. | Requires managing a child process or having `lcr` installed on `PATH`. Needs a new Reviewer auth path for a non-browser client (§4.2). |
| **Option B: Embedded server inside the extension** | Extension runs `ReviewService` + the local HTTP server (`agent/*` routes) in-process when a Workspace opens and writes `server.json` so `lcr agent *` finds it automatically. | Zero manual `lcr server start`; single installable `.vsix` for the Reviewer; Reviewer calls stay in-process (no Reviewer auth problem). | Agents can only reach the review while VS Code is open on that Workspace (conflicts with PRD W2/W6); runs on Electron's bundled Node, which must provide `node:sqlite` and conflicts with ADR 0004's Node ≥ 24 floor (§4.3); two windows on one Workspace contend for `server.json`; leaves how agents obtain and update the CLI unsolved (§4.3). |

### Sequencing with Simplification Work

- M1–M2 of the [simplification implementation plan](./simplifications-impl-plan.md) are already landed, and M3 work has started. Determine whether to land or discard that in-progress work once the pivot is decided.
- **Simplification implementation will be paused once the open decisions in §6 are resolved.** M4–M6 (single `GET /ui/snapshot`, uniform Reviewer mutations and server-side slicing, snapshot-scoped agent reads) are useful prerequisites for either frontend; M7–M16 (the React UI rebuild) should not resume until the frontend decision is made, and would be cancelled if the VS Code extension becomes primary.
- Resolving this proposal is a product pivot: if the extension is chosen, update the domain specs and record an ADR (§4.11) as part of the decision, not after implementation.

---

## 3. Mapping `lcr` Concepts to VS Code APIs

### 3.1 Diff Viewer & Full LSP (`TextDocumentContentProvider` + `vscode.diff`)
- Register a read-only `TextDocumentContentProvider` for a custom URI scheme (e.g., `lcr-base:/<path>?base=<sha>`). It fetches Base-side file contents from `lcr` (via `GET /api/v1/ui/file` or `Vcs`).
- Clicking a changed file opens `vscode.diff(baseUri, workingFileUri, title)`.
  - **Left (Base) side:** `lcr-base:` URI — read-only, exact pinned Base commit content.
  - **Right (Working tree) side:** Real `file://` URI — gives full LSP (go-to-definition, hover, references, diagnostics, semantic tokens) and lets the Reviewer navigate seamlessly into unchanged files. Used only while the file on disk matches the loaded snapshot; otherwise a read-only `lcr-work:` snapshot document is shown instead (§4.1).
- **Unchanged files:** Opened normally in VS Code (`file://`), where the same `CommentController` allows commenting on any line.
- **Edge cases:**
  - **Added / untracked files:** left side is an empty `lcr-empty:` document.
  - **Deleted files:** right side is an empty `lcr-empty:` document; comments go on the `lcr-base:` side.
  - **Renames:** the `lcr-base:` URI uses the Base path (from the snapshot's rename map), the right side the new path.
  - **Binary files:** listed in the tree as "changed, not reviewable" (PRD D4) with no diff.
  - **Conflicted files:** opened as-is (conflict markers are content) with a warning in the tree (PRD D5).
- **Multi-file diff:** VS Code's multi-diff editor (the `vscode.changes` command; to be confirmed against the current API) could offer a single scrolling "review all changes" view at little extra cost.

### 3.2 Line & Range Comments (`CommentController` + `CommentingRangeProvider`)
- Register a `CommentController` whose `CommentingRangeProvider` enables commenting on all lines of:
  - `lcr-base:` documents (Base / deleted lines), and
  - `file://` documents inside the Workspace (added, context, and unchanged lines).
- **Multi-line ranges:** VS Code's `CommentController` supports dragging across multiple lines in the gutter to create a `CommentThread` with a multi-line `vscode.Range` (`startLine..endLine`), matching `lcr`'s Line Thread anchors (`path`, `side`, `start`, `end`).
- **Thread actions:**
  - Reply, edit/delete Draft comments, Resolve, and Reopen map directly to `lcr`'s Reviewer mutation endpoints.
  - Built-in **Comments** panel provides basic cross-file thread navigation. It does not cover PRD U3's filters/sort or PRD U4's unread indicator, so the extension still needs its own Thread triage and notification surfaces (§4.12).

### 3.3 Sidebar & Review Controls (`TreeDataProvider` + Status Bar / Commands)
A dedicated **Local Code Review** activity-bar view container hosts:
1. **Changed Files & Commented Files tree:** Lists changed files (with git status and thread counts) plus unchanged files that have Line Threads. Clicking a file opens its `vscode.diff` (or `file://` for unchanged files).
2. **Workspace Threads view:** Displays Review-wide Workspace Threads (not attached to any file/line), with actions to create, reply, resolve, and reopen.
3. **Thread Triage view (PRD U3):** Lists every Thread with filters for Open/Resolved, waiting-on, and Outdated, sorted by latest activity or id, and opens the Thread's file/overview at its position. A `TreeDataProvider` is the default; a webview is needed only if richer previews are required (§4.12).
4. **Toolbar, Status Bar & Notifications:**
   - **Reload** — triggers `lcr` snapshot sync / anchor relocation and refreshes diffs, file lists, and thread positions (aligning with the turn-based manual Reload model in [simplifications.md](./simplifications.md)).
   - **Submit Review (`N` drafts)** — sends all Reviewer Drafts in one atomic Submission.
   - **Complete Review** — confirms if Open Threads or unsubmitted Drafts exist, then completes the Review and resets Base to `HEAD`.
   - **Unread indicator** — an activity-bar badge or status-bar item counting Open Threads waiting on the Reviewer (PRD U4); VS Code has no browser tab title.

### 3.4 Agent Workflow (Preserved; Snapshot-Scoped)
- The `lcr agent *` commands, options, and `skill/SKILL.md` keep the same surface.
- Agents still read `server.json`, call `/api/v1/agent/*` with the bearer token, and receive exact `path:start-end` (or `workspace`) anchors with code excerpts and full comment history.
- Under the snapshot model ([simplifications-impl-plan.md](./simplifications-impl-plan.md) M6), agent excerpts and positions come from the **last UI snapshot**. The extension's **Reload** must therefore call `GET /api/v1/ui/snapshot` (not just re-read Threads), or agents will see stale positions.

---

## 4. Trade-offs, Risks & UX Friction Points

Adopting VS Code's built-in UI eliminates a large amount of frontend code, but introduces constraints where VS Code's APIs are opinionated. Items are ordered by severity.

### 4.1 Thread anchoring against a live `file://` buffer (correctness)

Under the snapshot model ([simplifications.md](./simplifications.md) §1.6, [impl plan](./simplifications-impl-plan.md) M5), `POST /ui/threads` sends `{ snapshot, path, side, start, end }` and the server reads the anchored lines from that snapshot tree. A `file://` buffer is not tied to any snapshot:

- If the agent edited the file after the last **Reload**, or the Reviewer typed in the buffer without saving, the selected line numbers point at different content in the snapshot. The server would **silently anchor the wrong lines**, which is worse than flagging the Thread Outdated.
- The diff on screen is VS Code's own base ↔ live-disk diff, not the snapshot diff, so the changed-files tree and Thread positions (from the snapshot) can disagree with the diff they are drawn on. PRD D6's frozen diff does not hold for `file://` documents.
- The turn-based workflow covers the agent side (it is idle while the human reviews) but not the human editing in their own editor, which is the main reason to be in an editor.
- A `file://` side can also go stale **while open**: VS Code auto-format/save, Source Control checkout or discard, another extension, or the Reviewer's own edits change disk without the extension initiating anything. Under manual Reload there is no server push, so the extension must detect this through VS Code file/document events and mark the diff stale (prompting **Reload**); otherwise the diff, snapshot positions, and Thread anchors silently diverge.
- Even a fresh `file://` document is editable. The proposal needs an explicit policy for Reviewer edits during review (warn, stale banner, require Reload) and must state that ADR 0003 / PRD U6 covers lcr, not VS Code's own editing and Source Control actions.

**Mitigation (keeps full LSP in the common case):**

1. **Hybrid right side.** When opening a diff, compare the file on disk with the snapshot blob (the server already has both). If they match (the normal turn-based case), use `file://`. If not, open a read-only `lcr-work:` snapshot document labelled *stale — Reload* (syntax highlighting only, no LSP). Re-check when the document or disk changes while open, not only on first open.
2. **Server-checked Thread creation.** The client also sends the selected line text with `POST /ui/threads`. If it does not match the snapshot at `start..end`, the server returns `409` and the extension prompts a **Reload**. This extends the M5 request contract with validation input, and catches wrong anchors but not a wrong diff on screen — pair it with stale detection and clean-buffer checks.
3. **Dirty buffers.** Refuse (or warn before) commenting on a `file://` document with `isDirty === true`; offer a snapshot-backed `lcr-work:` view instead so the Reviewer can comment on snapshot content without anchoring unsaved buffer text.

### 4.2 Reviewer authentication for a non-browser client (Option A)

`/api/v1/ui/*` requires the `lcr_<port>` cookie plus a matching `Origin: http://<Host>` header on mutations ([API](../specs/API.md) §2.1–2.2). A Node client in the extension host fits neither cleanly.

- **Bearer token on `/ui/*`** is the simplest route, but the token lives in `server.json`, which every agent already reads. Any agent (including a prompt-injected one) could then call `/ui/submit` or `/ui/review/complete`. PRD §5 says roles are not a security boundary against local processes, but today the role split is at least enforced by surface; this would remove even that.
- **Separate Reviewer token**, issued by `lcr server start` to a second file (or passed to the extension when it spawns the server), keeps the surfaces distinct: agents keep reading the Author token, and only the extension gets the Reviewer token.
- **Replaying the browser handshake** (fetch `/?t=`, keep the cookie, forge `Origin`) works but is a hack around checks meant for browsers.

The exact Reviewer-token handoff is still open: where it lives (for example a separate `reviewer.json` alongside `server.json`), its permissions (`0600`), rotation/lifecycle, and how the extension obtains it when it connects to an already-running server versus spawns one itself. Option B avoids this entirely, since Reviewer calls stay in-process.

### 4.3 Runtime constraints for Option B

- The storage layer uses `node:sqlite`, and [ADR 0004](../adr/0004-node-is-the-only-supported-runtime.md) requires Node ≥ 24. The extension host runs Electron's bundled Node, which has historically lagged upstream Node. Confirm its version and `node:sqlite` availability before treating Option B as viable (recent VS Code releases ship Node 24.x, but older releases and forks may differ; pin a minimum VS Code version accordingly).
- Two VS Code windows on the same Workspace would each try to start a server and write `server.json`.
- Agents can only reach the Review while VS Code is open on that Workspace, which conflicts with PRD W2/W6 (one long-running server per Workspace, started explicitly).
- **CLI/server version skew:** under Option B the embedded server changes on the VS Code extension release cycle, while agents still use a separately installed `lcr` CLI on `PATH`. DESIGN §5.7 makes mismatched descriptor versions fail, so an extension update can break `lcr agent *` until the npm CLI is upgraded. Option B also does not solve how agents obtain or update that CLI, so "single installable `.vsix`" covers only the Reviewer side.

### 4.4 Drafts → Batch Submit UX & CommentController projection cost

- VS Code's `CommentController` does not have a native visual distinction between unsent Drafts and Submitted comments, nor a built-in "Will resolve on Submit" badge.
- *Mitigation:* Use `Comment.label` (e.g. `Draft`) and `CommentThread.label` (e.g. `Will resolve on Submit`), paired with a prominent **Submit (`N`)** button in the sidebar toolbar and status bar. The GitHub Pull Requests extension uses the same pattern for pending review comments (`Pending` label).
- **Not a thin adapter.** Labels and a Submit button hide a substantial projection layer: mapping lcr Thread/Comment ids to `CommentThread`/`Comment` objects, recreating threads on Reload and path changes, optimistic/temporary comments and rollback on API errors, per-comment Edit/Delete commands and context menus, drafted Resolve/Reopen actions, resolved state, and loading/error states. The GitHub Pull Requests extension's comment controller is several hundred lines before its review UI; size and unit-test this as a distinct module (for example `ReviewProjection`) instead of assuming it is little glue.

### 4.5 Workspace-level Threads

- `CommentController` threads must be anchored to a document URI and `Range`.
- *Mitigation (recommended):* Render a generated read-only `lcr-workspace:overview` document with one line (e.g. a heading) per Workspace Thread, plus a trailing line for starting a new one. Each Workspace Thread attaches to its line, so reply, edit, Draft, resolve and reopen reuse the same `CommentController` UI as Line Threads. A sidebar tree can list Workspace Threads and open the overview at the right line, but cannot host comment editing itself; a webview would mean rebuilding the comment UI.
- The synthetic document is a workaround: it adds a generated editor tab and requires one stable line per Thread across **Reload**; keep it read-only, regenerate positions deterministically, and keep the sidebar as the navigation surface.

### 4.6 Outdated, Deleted & Renamed Thread Snapshots

- When a Line Thread becomes Outdated after code changes, `CommentThread` still needs a valid line range to attach to.
- *Mitigation:* Clamp the thread to its last known line (or EOF), mark its label `Outdated`, and include the original anchored code snapshot as a fenced Markdown block in the thread header/body.
- If the last-known file was **deleted** (or its path no longer resolves), clamping to EOF on `file://` is impossible, yet the Thread must not silently disappear. Render it in the Thread Triage view and/or on a read-only last-known-snapshot document; choose the approach in §6.
- On the working-tree side, renamed targets are re-projected at `curPath` on **Reload**; Base-side anchors never move (DESIGN §5.1).

### 4.7 Base-side LSP

- Only the `file://` working-tree side gets full LSP; `lcr-base:` (and stale `lcr-work:`) virtual documents get syntax highlighting and basic text navigation only.

### 4.8 Read-only guarantee (ADR 0003 / PRD U6)

- `lcr` itself still never mutates the working tree or git state, though the user can naturally edit `file://` buffers in VS Code since they are in their editor (see §4.1 for how this interacts with anchoring).

### 4.9 Distribution & remote development

- Cursor, Windsurf and other forks install extensions from **Open VSX**, not the Microsoft Marketplace, so "forks supported" means publishing to both.
- For Remote-SSH, WSL and Dev Containers, declare `extensionKind: ["workspace"]` so the extension runs where the code and the `lcr` server live and can reach that machine's `127.0.0.1`. Option A works unchanged in this setup; the Reviewer token file lives on that remote machine too.
- The extension adds a second release artifact and cadence alongside the npm CLI: VSIX packaging, Marketplace and Open VSX publishing, an `engines.vscode` floor, and the extension-host Node requirement all have to be maintained and tested.
- Extension and server upgrade independently in Option A. The proposal needs an explicit compatibility contract and error UX when the extension and `lcr server` versions differ (extending DESIGN §5.7's `server.json` version check rather than failing mid-review).
- The extension needs a home and build in this single-package repo (manifest, `@types/vscode`, bundling, dependency boundaries, packaging scripts) or a second package/workspace layout; decide how `npm run verify` covers it.

### 4.10 Testing

- An extension adds a new end-to-end harness (`@vscode/test-electron`, Electron/Xvfb in CI) that `npm run verify` does not cover today, plus new dependency boundaries for the extension package.
- Keep the `ReviewProjection` mapping and triage logic pure and unit-testable under Node so most coverage does not depend on launching VS Code; reserve extension-host tests for editor integration, commands, and virtual documents.

### 4.11 Spec impact

- This is a product pivot: PRD §1 defines lcr as "a web UI". Whichever strategy is chosen, the PRD (§1, §6, D6, U1–U5, SEC2/SEC3), DESIGN, API (Reviewer auth) and ADRs need updating, and a new ADR should record the frontend decision.

### 4.12 Thread triage, notifications & UI parity

- PRD U3 (filter by status, waiting-on and Outdated; sort by latest activity) is not provided by VS Code's Comments panel. It requires a dedicated sidebar tree or webview, adding custom UI code that the "thin adapter" comparison does not account for (§3.3, §4.4).
- PRD U4 has no tab title in VS Code; map the unread count to an activity-bar badge or status-bar item, and define behaviour across multiple windows.
- Remaining PRD UI surfaces need explicit VS Code equivalents before implementation: missing-Base blocking recovery (**End Review and reload from HEAD**), merge-conflict and untracked-overflow warning banners, **Complete Review** confirmation listing Open Threads and Draft count, Quick Open disabled on untracked overflow, and keyboard shortcuts (`Shift+R`, Submit, next/previous file and Thread, toggle drafted Resolve).
- Native notifications/modals can cover simple confirmations; richer flows (missing-Base recovery, triage filters/previews) may need a webview, which brings back React/webview code plus its CSP and testing obligations.

### 4.13 Concurrency, multi-window & multi-root Workspaces

- Two VS Code windows on the same Workspace each create their own `CommentController` instances and views. Under manual Reload nothing pushes between them; one window's Submit, Complete Review or Reload leaves the other displaying stale Threads and possibly allowing conflicting Draft edits. Decide on a single-owner window (secondary windows read-only or prompted to reclaim), focus-triggered stale prompts (never automatic reload, to preserve D6), or another coordination policy.
- `lcr` is one server per git top-level Workspace, but a VS Code window may be multi-root or opened on a subfolder. The extension must resolve the Workspace/`server.json` for the active folder and define behaviour when one window contains multiple repo roots (one controller per Workspace, or scope to single-root windows).
- Option A auto-spawn races are mostly handled by the server's startup lock, but the extension still needs clear error and recovery UI for startup, auth, and version failures.

### 4.14 Validation gate and relationship to the pivot

- Before cancelling M7–M16 and rewriting specs, run a timeboxed vertical spike against the existing server (Option A): open a changed file with `lcr-base:` + `file://` and the stale path, create/edit/delete Drafts on both sides, draft Resolve/Reopen, Submit, Reload with an agent reply and moved/outdated/deleted Thread, Reviewer auth, and extension packaging/tests.
- If the spike succeeds, record the ADR, update PRD/DESIGN/API, pause the simplification plan, and keep only the backend milestones the extension still needs (M4–M6) rather than resuming M7–M16.
- If it fails or the projection/triage cost exceeds the custom viewer, resume the browser UI plan instead.

---

## 5. Comparison: VS Code Extension vs. Standalone Web UI

| Dimension | VS Code Extension | Standalone Web UI (`src/ui/`) |
|---|---|---|
| **LSP (go-to-def, hover, refs)** | Full LSP on working-tree side | None |
| **UI code to build & maintain** | Substantial projection layer over VS Code APIs: CommentController mapping, virtual docs, triage view, sidebar, auth, packaging — smaller than a custom diff renderer, but not "thin" (§4.4) | Full custom diff viewer, virtualizer, highlighter, sidebar, fuzzy finder |
| **Editor support** | VS Code & forks only (no Zed) | Any editor (browser-based) |
| **Review UX fidelity** | Constrained by `CommentController` (drafts, workspace threads, outdated cards need conventions) | Full control over every PRD detail |
| **Thread triage & notifications (PRD U3/U4)** | Rebuilt as sidebar/webview + activity-bar/status-bar badge (§4.12) | Built into the custom UI |
| **Frozen diff (PRD D6)** | Only on `lcr-base:` / stale `lcr-work:` documents; `file://` side is live (§4.1) | Fully frozen per snapshot |
| **Distribution** | VS Code Marketplace + Open VSX, plus the `lcr` CLI on `PATH` (Option A) | `lcr` CLI only |
| **Startup / friction** | Seamless inside VS Code (especially with Option B) | Run `lcr server start` and switch to browser |
| **Multi-window / multi-root** | Needs explicit ownership and Workspace-selection policy (§4.13) | One browser tab per server; simpler |

---

## 6. Open Decisions Before Proceeding

Each decision lists the options and a current recommendation. **Simplification implementation pauses once these are resolved.**

1. **Primary frontend strategy:**
   - **VS Code only:** Drop `src/ui/` (and browser cookie/CSP/static-asset serving) and make the VS Code extension the sole Reviewer UI.
   - **Dual frontend:** Build the VS Code extension first as a client of `lcr server`, keeping the door open to finish `src/ui/` later for Zed/Neovim/browser users.
   - *Recommendation:* **VS Code first, as a client of the existing HTTP API, after a successful spike (§4.14).** Keep the server's browser support during validation (cookie handshake, static serving) since it is already built and cheap to keep. **Pause the [simplification impl plan](./simplifications-impl-plan.md) once this is decided**; if VS Code becomes primary, keep only M4–M6 and cancel M7–M16 so no throwaway diff viewer is built. Maintaining two full UIs long-term adds parity and test cost, so choose one primary frontend.
2. **Server lifecycle (Option A vs. Option B):**
   - Spawn/connect to `lcr server` as a separate process, or embed the server inside the VS Code extension?
   - *Recommendation:* **Option A**, once decision 3 is settled, with an explicit extension↔server compatibility check (§4.9). Option B's runtime constraint, CLI version skew, and coupling of agent access to an open editor work against PRD W2/W6 and ADR 0004.
3. **Reviewer authentication for the extension (Option A only):**
   - Bearer token on `/ui/*`, a separate Reviewer token, or replaying the browser cookie handshake (§4.2)?
   - *Recommendation:* **Separate Reviewer token**, so agents reading `server.json` cannot act as the Reviewer. Also settle where/how it is issued and stored (for example `reviewer.json`, `0600`), how it rotates, and how the extension receives it when connecting to an existing server.
4. **Working-tree URI and edit/stale policy (`file://` vs. `lcr-work:`):**
   - Confirm `file://` when disk matches the loaded snapshot and `lcr-work:` when stale, plus: whether the extension watches open files/disk for staleness, how Reviewer edits and dirty buffers are handled, and whether `POST /ui/threads` is extended to validate selected text (§4.1).
   - *Recommendation:* **Hybrid right side** (`file://` when matching the snapshot, `lcr-work:` otherwise), detect staleness while open via VS Code document/file events, block commenting on dirty buffers, add server-checked selected-text validation, and prompt **Reload** rather than auto-refreshing. Accept the PRD D6 exception for the `file://` side.
5. **Workspace Threads presentation:**
   - Sidebar tree/webview panel vs. virtual `lcr-workspace:` document.
   - *Recommendation:* **Virtual `lcr-workspace:overview` document**, one deterministic line per Workspace Thread, so the `CommentController` UI is reused (§4.5). Keep it read-only and regenerate it on **Reload**.
6. **Thread triage and unread notifications (PRD U3/U4):**
   - Options: sidebar `TreeDataProvider` + built-in Comments panel vs. a webview; activity-bar badge vs. status-bar item for the unread count.
   - *Recommendation:* **Sidebar tree for triage** (status/waiting-on/Outdated filters, latest-activity sort) and an **activity-bar badge** for Open Threads waiting on the Reviewer. Avoid a webview for the MVP unless Thread previews require it.
7. **Outdated, deleted and renamed Threads:**
   - Options: clamp Outdated threads to last-known line, render on a read-only last-known-snapshot document, and/or list only in triage; how renamed targets follow `curPath`.
   - *Recommendation:* Renamed targets move to `curPath` on **Reload**; Outdated threads on existing files clamp to their last-known line with the `Outdated` label and snapshot block; threads whose file is deleted or missing render in triage and on a read-only last-known-snapshot document so they are never silently dropped (§4.6).
8. **Concurrency, multi-window and multi-root Workspaces:**
   - Options: single-owner window per Workspace with secondary windows read-only/prompted to reclaim; or every window owns a view with explicit stale prompts; multi-root window support vs. single-repo-folder scope.
   - *Recommendation:* **One owning window per Workspace**; other windows show a read-only/explicit reclaim state. Resolve the git top-level from the active folder; define multi-root behavior (one controller per repo root, or scope the MVP to single-root windows) rather than assuming one folder.
9. **Extension repository layout, distribution and release compatibility:**
   - Options: extension as a second package/workspace or subfolder in this repo; VSIX build and CI coverage; publish to Marketplace + Open VSX; `engines.vscode` floor; extension↔server/CLI version compatibility.
   - *Recommendation:* Keep the extension in this repo with its own manifest/build wired into `npm run verify`, publish VSIX to both registries alongside the npm CLI, and enforce an explicit extension↔server version check with clear error/recovery UI. Keep the npm CLI as the agent install path.
10. **Validation gate before the pivot:**
   - Options: proceed directly to a full extension build and spec rewrite, or timebox a vertical spike first.
   - *Recommendation:* **Timeboxed vertical spike on the criteria in §4.14 first.** Only if it passes: write the ADR, update PRD/DESIGN/API (§4.11), pause/cancel the simplification UI milestones, and migrate M4–M6 as needed. If it fails, resume the browser UI plan with the simplifications work already in progress.
