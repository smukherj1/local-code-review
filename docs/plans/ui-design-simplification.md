# UI Design Simplification — Clean-Slate Component Sketch

**Status:** Initial architecture sketch for review
**Domain specs:** [PRD](../specs/PRD.md) · [DESIGN](../specs/DESIGN.md) · [GLOSSARY](../../GLOSSARY.md)

## 1. Design Goals & Key Simplifications

1. **Deep components with tiny interfaces:** Every major component owns its full vertical slice — its UI state, lazy server queries, mutations, and error handling — behind 0 to 2 props. Parent components do not pass mutation callbacks or loading flags down through intermediate layers.
2. **One shared read model, joined once:** Only two server resources are global (`GET /ui/diff` and `GET /ui/state`). A single root session joins live Threads with the frozen diff's positions once, so no child component ever reconciles live Thread state with snapshot line numbers.
3. **Single-target center stage (UX simplification):** Workspace Threads and file diffs never stack vertically. The left sidebar places a **Workspace** entry above the file lists, and the center stage renders *either* the Workspace conversation view *or* one file's diff using 100% of the viewport height.
4. **Snapshot-keyed lazy fetching:** Secondary snapshot reads — the full Workspace file tree (`GET /ui/tree`), collapsed-file diffs (`GET /ui/diff/file`), and full file blobs (`GET /ui/file`) — are fetched lazily inside the specific component that needs them and cached immutably by `snapshot` SHA.
5. **Keyed remounts instead of reset effects:** Per-file transient UI state (expanded context gaps, selected lines, hunk cursor) lives inside a child keyed by `${snapshot}:${path}` so switching files or reloading resets it automatically.
6. **Declarative navigation instead of imperative refs:** Jumping to a Thread sets declarative navigation state (`view` + `focusedThread` with a sequence counter). Whichever view renders that Thread scrolls to it once its rows are ready. File-only shortcuts (`j`, `k`, `c`) live inside the file viewer itself.
7. **Thinner create-thread API:** Reshaping `POST /ui/threads` to accept `{ base, snapshot, path, side, start, end, body }` lets the server slice the anchored lines and surrounding context directly from its frozen `base` / `snapshot` git trees, removing client-side anchor extraction.

---

## 2. Architecture Overview (Step by Step)

We build the UI in four layers, from shared session state down to self-contained conversation primitives:

1. **Step 1 — Shared Core (`ReviewSession`):** Fetches the frozen diff snapshot and live Review state, listens to the server's SSE invalidation stream, joins Threads with their frozen screen positions, and holds the active navigation target (`"workspace"` vs `{ kind: "file", path }`) plus the currently focused Thread.
2. **Step 2 — Screen Frame & Top Chrome (`WorkspaceShell`, `ReviewHeader`):** `WorkspaceShell` arranges the layout regions, handles global keyboard shortcuts, and switches the center stage. `ReviewHeader` owns top-bar actions — Reload, batch Submit, Complete Review (including its confirmation dialog), shortcut help, and status/warning banners.
3. **Step 3 — Navigation & Triage Panels (`WorkspaceSidebar`, `FileFinderModal`, `ThreadDirectory`):** `WorkspaceSidebar` and `FileFinderModal` navigate between the `"Workspace"` target and any file in the repository, lazily sharing the cached snapshot file tree (`GET /ui/tree`). `ThreadDirectory` is an optional right-side drawer for filtering, sorting, and jumping to Threads across the Review.
4. **Step 4 — Center Stage & Conversation Primitives (`WorkspaceOverview`, `FileReviewPane`, `ThreadCard`, `NewThreadComposer`):** Depending on the active target, the center stage mounts either `WorkspaceOverview` (overall Review Threads) or `FileReviewPane` (virtualized diff/file viewer, highlighting, context expansion, line selection). Both render conversations using the same self-contained `ThreadCard` and `NewThreadComposer`, which talk directly to the server's Thread/Comment endpoints.

```mermaid
flowchart TD
    Session["ReviewSession (Root Store & SSE)"]
    Shell["WorkspaceShell (Layout & Global Shortcuts)"]

    Header["ReviewHeader (Reload, Submit, Complete, Banners)"]
    Sidebar["WorkspaceSidebar (Workspace Item + File Lists)"]
    Finder["FileFinderModal (Fuzzy Go-to-File)"]
    Directory["ThreadDirectory (Right Triage Drawer)"]

    Overview["WorkspaceOverview (Overall Review Threads)"]
    FilePane["FileReviewPane (Single-File Diff & Code Engine)"]

    Card["ThreadCard (Self-Contained Thread & Mutations)"]
    Composer["NewThreadComposer (New Workspace or Line Thread)"]

    Session --> Shell
    Shell --> Header
    Shell --> Sidebar
    Shell --> Finder
    Shell --> Directory
    Shell -->|"view = workspace"| Overview
    Shell -->|"view = file(path)"| FilePane

    Overview --> Card
    Overview --> Composer
    FilePane --> Card
    FilePane --> Composer
```

### Server Data Ownership Map

| Endpoint / Stream | Owner | Lifecycle |
|---|---|---|
| `GET /ui/diff` | `ReviewSession` | Fetched once on load; frozen until explicit `reload()` |
| `GET /ui/state` | `ReviewSession` | Fetched on load; auto-invalidated by SSE events |
| `GET /ui/events` (SSE) | `ReviewSession` | Invalidates `ui/state` on review/thread/draft events; sets `filesChangedOnDisk` on `disk-changed` |
| `POST /ui/submit` | `ReviewHeader` ( & `s` shortcut ) | Invalidates `ui/state` |
| `POST /ui/review/complete` | `ReviewHeader` | Owns 2-step confirmation flow; invalidates `ui/state` |
| `GET /ui/tree?snapshot` | `WorkspaceSidebar` & `FileFinderModal` | Lazy (only when Full Tree or Quick Open is used); cached immutably per `snapshot` |
| `GET /ui/diff/file?snapshot&path` | `FileReviewPane` | Lazy ("Load anyway" on collapsed files); cached immutably per `(snapshot, path)` |
| `GET /ui/file?snapshot&path&side` | `FileReviewPane` | Lazy (unchanged files & expanded context gaps); cached immutably per `(snapshot, path, side)` |
| `POST /ui/threads` | `NewThreadComposer` | Creates Workspace or Line Thread; invalidates `ui/state` |
| `POST / PATCH / DELETE` Comments & Pending Status | `ThreadCard` | Per-card mutations; invalidates `ui/state` |

---

## 3. Component Catalog

### Step 1: Shared Core

#### `ReviewSession` (Root Provider)
The single source of shared read data and cross-pane navigation state. Nothing visual lives here.

- **Functionality:**
  - Fetches the frozen diff snapshot and live Review state, and subscribes to SSE events.
  - Updates `document.title` to `(<waitingOnReviewer>) lcr`.
  - Joins live Threads with the loaded diff's `positions` map once into canonical `ResolvedThread` objects:
    - Line Threads present in `positions` use the snapshot's relocated `{ path, start, end, outdated }`.
    - Newly created Line Threads not yet in `positions` stay pinned to their clicked `{ path, side, start, end }` with `outdated: false` until the next `reload()`.
  - Pre-computes derived collections: `workspaceThreads`, `lineThreadsByPath`, `commentedUnchangedPaths` (unchanged files that have Line Threads), `changedFiles`, and `draftCount` (Draft Comments + drafted status changes).
  - Exposes navigation helpers to switch views or step through files and Threads.
- **Owned State & Server Data:**
  - Queries: `GET /ui/diff` (frozen), `GET /ui/state` (live).
  - Stream: `GET /ui/events` SSE connection.
  - Client state:
    - `filesChangedOnDisk: boolean` (set by `disk-changed` SSE; cleared immediately *before* refetching `GET /ui/diff` on `reload()`).
    - `view: { kind: "workspace" } | { kind: "file"; path: string }` (defaults to first changed file if any, otherwise `{ kind: "workspace" }`).
    - `focusedThread: { id: number; seq: number } | null` (`seq` increments on every jump so re-selecting the active Thread still scrolls to it).
- **Interface / API (via Context):**
  - Read model: `{ review, base, snapshot, diffStatus, repoWarnings, filesChangedOnDisk, changedFiles, workspaceThreads, lineThreadsByPath, allThreads, commentedUnchangedPaths, draftCount }`.
  - Navigation & actions: `{ view, focusedThread, openWorkspace(), openFile(path), jumpToThread(id), stepFile(±1), stepThread(±1), reload(), isReloading }`.

---

### Step 2: Screen Frame & Top Chrome

#### `WorkspaceShell`
Top-level screen layout, modal coordination, and global keyboard listener.

- **Functionality:**
  - Renders `ReviewHeader`, the 3-column body (`WorkspaceSidebar`, center stage, optional `ThreadDirectory`), and conditional `FileFinderModal`.
  - Switches the center stage cleanly based on `diffStatus` and `view`:
    - Loading / error placeholders while initial `GET /ui/diff` resolves.
    - When `diffStatus === "base-missing"` (pinned Base commit was pruned by git) and `view.kind === "file"`: renders a fallback list of `ThreadCard`s so existing Line Threads remain readable and actionable.
    - When `view.kind === "workspace"`: renders `WorkspaceOverview`.
    - When `view.kind === "file"`: renders `FileReviewPane` for `view.path`.
  - Binds global shortcuts (`[`/`]` prev/next changed or commented file, `n`/`p` next/prev Thread, `r` draft-resolve focused Open Thread, `s` submit all Drafts, `Ctrl/Cmd+P` file finder, `?` shortcut help), suppressed when any modal is open or focus is in an input/textarea.
- **Owned State & Server Data:**
  - `threadDirectoryOpen: boolean` (whether the right-hand Thread drawer is visible).
  - `activeModal: "file-finder" | "shortcuts" | null` (single union so global modals cannot overlap).
  - Uses `POST /ui/submit` and `PUT /ui/threads/:id/pending-status` solely for the `s` and `r` keyboard shortcuts.
- **Interface / API:**
  - Props: none (mounts inside `ReviewSession`).

#### `ReviewHeader`
Top toolbar, repo/reload banners, batch Submission, and Review completion flow.

- **Functionality:**
  - Renders workspace title, active Review status indicator, Quick Open button, Thread drawer toggle (with total Thread count), `?` shortcuts button, **Submit** button (showing `draftCount`), **Complete Review** button (when a Review is active), and **Reload** button.
  - Renders the Reload prompt banner when `filesChangedOnDisk` is true, plus repository warning banners (`conflicts`, `base-missing`, `untrackedOverflow`).
  - Runs `POST /ui/submit` when Submit is clicked.
  - Runs the full Complete Review flow (`POST /ui/review/complete`): attempts `{ confirm: false }` first, and if the server responds with `409 open-threads`, opens its own confirmation dialog listing the Open Threads and unsubmitted Draft count before retrying with `{ confirm: true }` and resetting `view` on completion.
- **Owned State & Server Data:**
  - Mutations: `POST /ui/submit`, `POST /ui/review/complete`.
  - Local state: `completeConfirmation: { openThreadIds: number[]; draftCount: number } | null` and local submission/completion error state.
- **Interface / API:**
  - Props: `{ threadDirectoryOpen: boolean, onToggleThreadDirectory: () => void, onOpenFileFinder: () => void, onOpenShortcuts: () => void }`.
  - Reads `review`, `draftCount`, `allThreads.length`, `filesChangedOnDisk`, `repoWarnings`, `reload()`, and `isReloading` from `ReviewSession`.

---

### Step 3: Navigation & Triage Panels

#### `WorkspaceSidebar`
Left navigation rail for switching between the overall Workspace conversation and individual files.

- **Functionality:**
  - Renders a pinned **Workspace** item at the top (showing the Workspace Thread count and active highlight when `view.kind === "workspace"`).
  - Below it, defaults to **Changed files** (with change-kind badge: Added, Modified, Deleted, Renamed, Submodule, Symlink) plus a separate **Commented** group for unchanged files that have Line Threads.
  - Provides a **Full tree** toggle that switches the list to every non-ignored file in the frozen `snapshot`, annotated with change/comment badges.
- **Owned State & Server Data:**
  - Local state: `showFullTree: boolean`.
  - Lazy query: `GET /ui/tree?snapshot=<sha>`, enabled *only* when `showFullTree === true` and `snapshot` is non-empty (cached immutably by `snapshot` SHA).
- **Interface / API:**
  - Props: none (reads `view`, `snapshot`, `changedFiles`, `workspaceThreads.length`, `commentedUnchangedPaths`, `openWorkspace()`, and `openFile(path)` from `ReviewSession`).

#### `FileFinderModal`
Keyboard-driven fuzzy file picker (`Ctrl/Cmd+P`) covering the entire Workspace.

- **Functionality:**
  - Fuzzy-matches query text against all non-ignored Workspace paths from the current `snapshot`, supports Up/Down/Enter/Escape navigation, calls `openFile(path)` on pick, and closes.
- **Owned State & Server Data:**
  - Lazy query: `GET /ui/tree?snapshot=<sha>`, enabled when mounted (shares the exact same TanStack Query cache entry as `WorkspaceSidebar`).
  - Local state: `query: string`, `highlightedIndex: number` (reset cleanly because the component mounts only when open).
- **Interface / API:**
  - Props: `{ onClose: () => void }` (conditionally mounted when `activeModal === "file-finder"`; reads `snapshot` and `openFile` from `ReviewSession`).

#### `ThreadDirectory`
Collapsible right-hand drawer listing all Threads for filtering and activity triage.

- **Functionality:**
  - Lists every Thread (Workspace and Line) with `#id`, Open/Resolved status, Outdated badge, `waitingOn` badge, resolved location (`Workspace` or `path:start-end`), and one-line preview of the latest Comment.
  - Filters by `status` (`all | open | resolved`), `waitingOn` (`all | reviewer | author`), and `outdatedOnly`, and sorts by `latest-activity` (default) or `id`.
  - Clicking any item calls `jumpToThread(thread.id)`, which navigates the center stage to `"workspace"` or that Thread's file and scrolls to the Thread.
- **Owned State & Server Data:**
  - Local state: `statusFilter`, `waitingFilter`, `outdatedOnly`, `sortOrder`.
  - Server data: none directly (reads pre-resolved `allThreads` and `focusedThread` from `ReviewSession`).
- **Interface / API:**
  - Props: `{ onClose: () => void }` (conditionally mounted when `threadDirectoryOpen === true`).

---

### Step 4: Center Stage & Conversation Primitives

#### `WorkspaceOverview`
Center-stage view for overall Review conversations (`view.kind === "workspace"`).

- **Functionality:**
  - Displays a header with "New Workspace Thread" button, an inline `NewThreadComposer` when composing, and all Workspace Threads rendered via `ThreadCard` (or an empty-state prompt when none exist).
  - Scrolls the matching `ThreadCard` into view whenever `focusedThread` targets a Workspace Thread.
- **Owned State & Server Data:**
  - Local state: `isComposing: boolean`.
- **Interface / API:**
  - Props: none (reads `workspaceThreads`, `base`, and `focusedThread` from `ReviewSession`).

#### `FileReviewPane`
Self-contained single-file diff, full-file code viewer, syntax highlighter, and inline Thread host (`view.kind === "file"`).

- **Functionality:**
  - Outer wrapper holds persistent `layout: "unified" | "split"` preference and mounts an inner body keyed by `${snapshot}:${path}` so all per-file transient state resets automatically on file or snapshot switch.
  - Handles every file reviewability mode internally:
    - **Normal changed file:** renders hunks from `ReviewSession`, with expandable context gaps above, between, and below hunks.
    - **Collapsed changed file (lockfile, generated, large diff):** shows reason + "Load anyway" button that fetches `GET /ui/diff/file?snapshot&path`.
    - **Binary or submodule change:** shows non-text summary state (plus any Outdated Threads on that path).
    - **Unchanged file:** fetches full working-tree text via `GET /ui/file?snapshot&path&side=work` (with a "Load anyway" `force=1` prompt if the file exceeds size/line thresholds) and renders all lines as commentable code.
  - Runs offline Shiki syntax highlighting asynchronously for the visible code of the active file.
  - Supports single-click and Shift-click line-range selection in the line gutter on either `base` or `work` side, opening an inline `NewThreadComposer` directly below the selected range.
  - Virtualizes rows (hunk headers, context expanders, unified or split code lines, inline `ThreadCard`s anchored at their end line, plus a section for Outdated Threads whose lines aren't visible) so multi-thousand-line files stay fast.
  - Registers file-local keyboard shortcuts while mounted (`j`/`k` next/prev hunk, `c` open inline composer at current hunk) and scrolls virtualized rows to `focusedThread` once rows are ready (including after async unchanged/collapsed file loads).
- **Owned State & Server Data:**
  - Persistent state across files: `layout: "unified" | "split"`.
  - Per-`(snapshot, path)` state: `expandedGapIds: Set<string>`, `selection: { side, start, end } | null`, `forceLoadFullFile: boolean`, `loadCollapsedRequested: boolean`, `syntaxTokens`, and current hunk index.
  - Lazy snapshot-cached queries:
    - `GET /ui/diff/file?snapshot&path` (enabled when `loadCollapsedRequested` is true).
    - `GET /ui/file?snapshot&path&side` (enabled for unchanged files or when `expandedGapIds.size > 0`).
- **Interface / API:**
  - Props: **`{ path: string }`** (reads `snapshot`, `base`, the matching changed-file entry if any, `lineThreadsByPath[path]`, and `focusedThread` from `ReviewSession`).

#### `ThreadCard`
Self-contained Thread conversation and action card used identically inside `WorkspaceOverview`, `FileReviewPane`, and the `base-missing` fallback.

- **Functionality:**
  - Renders Thread metadata (`#id`, file/line range badge when needed, Open/Resolved status, `waitingOn` indicator, Outdated badge + original code snapshot when Outdated, and "Resolved by <actor> at <time>").
  - Renders Comments as safe Markdown (raw HTML disabled, fenced code blocks highlighted via Shiki).
  - For Reviewer Draft Comments, provides inline **Edit** and **Delete** controls (deleting the sole Draft Comment of an unsubmitted Thread removes the Thread — and discards an unsubmitted Review — automatically on the server).
  - Provides a reply box ("Add Draft", plus convenience "Comment & resolve" / "Comment & reopen" actions that chain comment creation + pending status update) and standalone **Resolve** / **Reopen** Draft toggles showing `"Will resolve/reopen on Submit"` with **Undo** (plus the hint when reopening without a Comment).
- **Owned State & Server Data:**
  - Mutations: `POST /ui/threads/:id/comments`, `PATCH /ui/comments/:id`, `DELETE /ui/comments/:id`, `PUT /ui/threads/:id/pending-status`, `DELETE /ui/threads/:id/pending-status` (each invalidates `GET /ui/state` on commit).
  - Local state: `replyDraft: string`, `editingCommentId: string | null`, `editBody: string`, per-action pending state, and local mutation error message.
- **Interface / API:**
  - Props: **`{ thread: ResolvedThread, isFocused?: boolean, showFilePath?: boolean }`**. Zero mutation callbacks.

#### `NewThreadComposer`
Self-contained form for opening a new Workspace Thread or Line Thread.

- **Functionality:**
  - Renders a focused Markdown textarea (with target summary such as `work L12–L16` or `Workspace`), `Ctrl/Cmd+Enter` submit shortcut, `Escape` / Cancel dismissal, and error display (such as `409 base-missing` prompting a Reload).
  - Calls `POST /ui/threads`, invalidates `GET /ui/state`, and invokes `onClose()` when committed.
- **Owned State & Server Data:**
  - Mutation: `POST /ui/threads`.
  - Local state: `body: string` and mutation pending/error state.
- **Interface / API:**
  - Props: **`{ target: ThreadTarget, onClose: () => void }`**, where:
    - `ThreadTarget = { kind: "workspace"; base: string } | { kind: "line"; base: string; snapshot: string; path: string; side: "base" | "work"; start: number; end: number }`.

---

## 4. Proposed Backend Contract Simplification

| Endpoint | Change | Why it simplifies the UI |
|---|---|---|
| `POST /api/v1/ui/threads` (`kind: "line"`) | Accept `{ kind: "line", base, snapshot, path, side, start, end, body }` instead of requiring client-computed `snapshot: string[]`, `contextBefore: string[]`, `contextAfter: string[]`, and `basePath` | The server already holds both the frozen `base` commit tree and `snapshot` tree in its object store and already computes rename maps during sync. Reading the blob on the server removes synthetic hunk reconstruction and line-slicing logic from `FileReviewPane` and `NewThreadComposer`. |

---

## 5. Questions & Next Decisions to Align On

1. **Overall hierarchy & boundaries:** Does this 4-step split (`ReviewSession` → `WorkspaceShell` / `ReviewHeader` → `WorkspaceSidebar` / `FileFinderModal` / `ThreadDirectory` → `WorkspaceOverview` / `FileReviewPane` + self-contained `ThreadCard` / `NewThreadComposer`) match the level of simplicity and depth you want?
2. **Default landing view:** When changed files exist, defaulting `view` to the first changed file jumps straight into code review (and defaults to `"workspace"` only when there are zero changed files). Would you prefer that, or always landing on `"workspace"` first?
3. **`POST /ui/threads` server-side anchor slicing:** Are you happy with moving anchor line/context extraction to the server using `{ base, snapshot, path, side, start, end }`?
4. **Inside `FileReviewPane` (next zoom-in):** Once the top-level boundaries above look good, should we zoom into `FileReviewPane`'s internal model (how unified/split rows, context expansion, and virtualization fit together cleanly) so it stays small and modular rather than becoming a monolith?
