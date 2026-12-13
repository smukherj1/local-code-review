# UI Design Simplification — Clean-Slate Component Sketch

**Status:** Design aligned — ready for implementation
**Domain specs:** [PRD](../specs/PRD.md) · [DESIGN](../specs/DESIGN.md) · [API](../specs/API.md) · [GLOSSARY](../../GLOSSARY.md)

## 1. Design Philosophy & Key Simplifications

**Clean-slate approach:** Evaluate product behavior, component boundaries, and modularization from scratch—with no requirement to preserve or minimize delta from the existing implementation.

1. **Manual Reload only (no SSE, no live updates, no file watcher):** Nothing changes in the browser in the background. When the Author finishes editing files and posting replies via `lcr agent *`, the Reviewer clicks **Reload** (or presses `Shift+R`) to pull in both the new code diff and the new Comments/resolutions together. This removes `GET /ui/events` (SSE), `EventBus`, the `chokidar` filesystem watcher, and the "Files changed on disk" banner.
2. **Turn-based workflow & snapshot-scoped Agent reads (no concurrent review/edits, no live Agent relocation):** We design for a strict turn-based loop (**Agent finishes coding → Reviewer reloads, reviews & clicks Submit → Agent reads feedback, edits code & replies → Reviewer clicks Reload**), not concurrent editing while reviewing. Line Thread positions relocate *only* when the UI loads a repository snapshot (`GET /ui/snapshot`). Both the UI and `lcr agent *` read those snapshot positions as-is—giving the Agent the Review's **pinned Base commit SHA**, the **UI snapshot timestamp**, and the **code excerpt** (commented lines + surrounding context) captured from that snapshot, with no client-side line math and no live-disk relocation during Agent CLI calls—and Agent replies appear on the next **Reload**.
3. **Single-target center stage, defaulting to `Workspace`:** Workspace Threads and file diffs never stack vertically. The left sidebar places a **Workspace** entry above the file lists, and the center stage renders *either* the Workspace Thread view (`WorkspaceOverview`) *or* a single file's diff using 100% of the viewport height—always defaulting to **Workspace** on initial load and after **Complete Review** rather than auto-opening the first changed file.
4. **Self-contained components with explicit, packaged inputs:** Each major UI component owns its own local UI state, on-demand server reads, mutations, and error messages. Rather than putting everything in a global React Context or threading dozens of primitive props, `WorkspaceShell` passes narrow, packaged typed objects as props to its direct children and exposes only one minimal shared context (`ReviewMutationContext`) for deep conversation leaves (`ThreadCard` and `NewThreadComposer`).
5. **On-demand file and Quick Open reads:** Heavy or optional reads—the repository file list for Quick Open (`GET /ui/tree`), collapsed large/generated diffs (`GET /ui/diff/file`), and full file text for unchanged files or expanded context (`GET /ui/file`)—are fetched only when the Reviewer asks for them, always scoped to the currently viewed snapshot so they match the diff on screen.
6. **Simpler Line Thread creation:** When opening a Line Thread (`POST /ui/threads`), the browser sends just the file path, diff side (`base` or `work`), line range, and current snapshot ID. The server reads the anchored code lines and surrounding context from Git itself, instead of the browser slicing code lines out of the diff view.
7. **Blocking recovery on pruned Base commit (no degraded review mode):** If an active Review's pinned Base commit was deleted from Git (e.g. `git gc --prune=now` after rewriting history), the UI does not mount a half-broken workspace or fallback Thread lists. Instead, it displays a blocking error screen with a single **End Review and reload from HEAD** action (`POST /ui/review/complete`).

---

## 2. Architecture Overview

### Single Manual-Reload Model (Zero Background Sync)

Because the human Reviewer already sees in their terminal or editor when a coding agent finishes its turn, the UI uses a purely request/response lifecycle with no background push channel:

1. **Full snapshot load (`GET /ui/snapshot`):** Runs when the UI opens, whenever the Reviewer clicks **Reload** (or presses `Shift+R`), and after **Complete Review**. In a single HTTP request, it snapshots the working tree, relocates Line Thread anchors to match that snapshot, and returns the changed files, diff hunks, repository warnings, *and* the active Review and Threads. Code and Author Comments always arrive together from the same moment.
2. **Direct Reviewer mutations (no `GET /ui/events`, no `GET /ui/state`):** When the Reviewer creates, edits, or deletes a Draft, toggles Resolve/Reopen, or clicks **Submit**, the browser is making that HTTP request directly. Each Reviewer mutation returns the updated Review/Threads state in its JSON response so the UI updates immediately *without* reloading the Git diff or shifting Thread line numbers.

### Four-Step Component Layers

1. **Step 1 — Root Screen Frame & Session Coordinator (`WorkspaceShell`):** Owns the top-level blocking screens, 3-column layout, global keyboard shortcuts, modal/drawer open state, manual **Reload** lifecycle, Review/Thread state, navigation, and per-snapshot repository file-tree cache (backed internally by `useReviewSession` and `useSnapshotTree`). Passes narrow packaged props to its direct children and provides one minimal shared context (`ReviewMutationContext`) for deep conversation leaves.
2. **Step 2 — Top Chrome (`ReviewHeader`):** Top toolbar and repository warning banners—shows Workspace identity and Review status, triggers Quick Open, Threads drawer, shortcut help, manual **Reload**, **Submit**, and **Complete Review** (with its confirmation dialog).
3. **Step 3 — Navigation & Triage Panels (`WorkspaceSidebar`, `FileFinderModal`, `ThreadDirectory`):** `WorkspaceSidebar` stays strictly focused on **Workspace**, **Changed files**, and **Commented** unchanged files; `FileFinderModal` (`Ctrl/Cmd+P`) provides keyboard fuzzy search across all repository files for opening any unchanged file; `ThreadDirectory` is a collapsible right-hand drawer for filtering, sorting, and jumping to any Thread.
4. **Step 4 — Center Stage & Conversation Cards (`WorkspaceOverview`, `FileReviewPane`, `ThreadCard`, `NewThreadComposer`):** Shows either `WorkspaceOverview` (Workspace Threads) or `FileReviewPane` (single-file diff or full-file code viewer). Both render conversations with `ThreadCard` and start new Threads with `NewThreadComposer`, which are the only components that read `ReviewMutationContext`.

```mermaid
flowchart TD
    Shell["WorkspaceShell (useReviewSession, Layout, Shortcuts & Context Owner)"]

    Header["ReviewHeader (Reload, Submit, Complete, Warnings)"]
    Sidebar["WorkspaceSidebar (Workspace Item + File Lists)"]
    Finder["FileFinderModal (Fuzzy Go-to-File)"]
    Directory["ThreadDirectory (Right Triage Drawer)"]

    Overview["WorkspaceOverview (Workspace Threads)"]
    FilePane["FileReviewPane (Single-File Diff & Code Viewer)"]

    Card["ThreadCard (Thread Conversation & Actions)"]
    Composer["NewThreadComposer (New Workspace or Line Thread)"]

    Shell -->|"packaged props"| Header
    Shell -->|"packaged props"| Sidebar
    Shell -->|"tree + callbacks"| Finder
    Shell -->|"threads + callbacks"| Directory
    Shell -->|"workspace threads + focus"| Overview
    Shell -->|"file target + line threads + focus"| FilePane

    Overview --> Card
    Overview --> Composer
    FilePane --> Card
    FilePane --> Composer

    Shell -. "ReviewMutationContext" .-> Card
    Shell -. "ReviewMutationContext" .-> Composer
```

### Data Flow & Server-Call Ownership

- **Root owns app-wide actions via packaged props:** `WorkspaceShell` owns app-wide session actions (`reload`, `submit`, `completeReview`) and passes them as plain callback + loading/error props (`ReviewSessionActions`) to `ReviewHeader`, so keyboard shortcuts (`Shift+R`, `s`), missing-Base recovery, and top-toolbar buttons run the exact same functions and share in-flight state.
- **Navigation panels are strictly prop-driven:** `WorkspaceSidebar`, `FileFinderModal`, and `ThreadDirectory` receive data arrays and `onSelect...` / `load` callbacks via plain props and never call the server directly.
- **Default to packaged typed props, not Context:** Anything used by only 1–2 components (`RepoWarnings`, `ReviewSessionActions`, `HeaderChromeControl`, `SnapshotTreeState`) or read only by direct children of `WorkspaceShell` (`ReviewState`, `SidebarNavigation`, `FileReviewTarget`, `ThreadFocus`) is passed explicitly as a packaged object prop—never put in shared Context. This keeps every component's data dependencies visible at its boundary and trivial to test in isolation.
- **Cards own per-Thread edits via one minimal Context (`ReviewMutationContext`):** `ThreadCard` and `NewThreadComposer` make their own per-Thread draft/comment/status API calls directly (owning their own local saving state and inline error text) and report the uniform `{ review, threads, waitingOnReviewer }` response up through `ReviewMutationContext` (`applyReviewState`). Because both components live 2–3 levels down inside `WorkspaceOverview` and `FileReviewPane` (including inside `FileReviewPane`'s virtualized diff-row subcomponents), this single context avoids threading 6+ mutation callbacks through diff-rendering layers. Because `applyReviewState` is a stable callback and `snapshotRef` only changes on **Reload**, Reviewer mutations do not trigger context-wide re-renders.

Each packaged prop type and the shared context type are introduced in [Section 3](#3-component-catalog) inside the **Props, wiring & API** section of the component that provides them, right after describing that component's user-visible behavior.

### UI Folder & Module Boundaries

`src/ui/` is organized into role-based feature folders with one-way imports enforced by `dependency-cruiser` so sibling feature folders never import one another:

- `shell/` — `WorkspaceShell`, `useReviewSession`, `useSnapshotTree` (the only UI folder that wires sibling feature folders together).
- `header/` — `ReviewHeader` and its Complete Review confirmation dialog.
- `navigation/` — `WorkspaceSidebar`, `FileFinderModal`, `ThreadDirectory`.
- `workspace/` — `WorkspaceOverview` (imports `threads/`).
- `file-review/` — `FileReviewPane` split into 4 focused units (imports `threads/`):
  1. **Pure row builder** (plain TypeScript, no React): converts diff hunks, file line counts, expanded gaps, Unified/Split mode, Threads, and selected lines into a flat display-row list (placing each Thread at its visible line, inside its unexpanded gap area, or at the bottom of the file when past EOF).
  2. **On-demand file loader & highlighter hook**: fetches full-file text or collapsed diffs when requested, caches fetched unchanged-file text and **"Load anyway"** diffs across file switches for the current snapshot (cleared on **Reload**), and runs Shiki syntax highlighting.
  3. **Virtualized diff viewport**: renders only on-screen rows via TanStack Virtual and handles scrolling to hunks/Threads plus file-local shortcuts (`j`/`k`, `c`).
  4. **`FileReviewPane` shell**: thin outer component rendering the file header, Unified/Split toggle, collapsed/non-text file cards, and the viewport.
- `threads/` — `ThreadCard`, `NewThreadComposer`, `ReviewMutationContext`.
- Shared leaf utilities (`api/`, `highlight/`, `markdown/`) — zero imports from feature folders.

### Server API Map

| Endpoint | Used By | What It Provides / Does | When It Runs |
|---|---|---|---|
| `GET /ui/snapshot` | `WorkspaceShell` (`useReviewSession`) | Frozen diff (including per-file `oldLineCount` / `newLineCount`), snapshot timestamp, repo warnings, and active Review/Threads (with relocated Thread line positions) in one call | App open, **Reload** (`Shift+R`), and after **Complete Review** |
| `POST /ui/submit` | `WorkspaceShell` (shared with `ReviewHeader` & `s` shortcut) | Sends all Reviewer Draft Comments and drafted status changes as one Submission; returns `{ review, threads, waitingOnReviewer }` | On **Submit** |
| `POST /ui/review/complete` | `WorkspaceShell` (shared with `ReviewHeader`) | Ends the active Review (after confirming Open Threads, or immediately on missing-Base recovery) and triggers `reload()` | On **Complete Review** or **End Review and reload from HEAD** |
| `GET /ui/tree?snapshot` | `WorkspaceShell` (for `FileFinderModal`) | List of all non-ignored file paths in the current snapshot | On demand when Quick Open (`Ctrl/Cmd+P`) is used; cached per snapshot |
| `GET /ui/diff/file?snapshot&path` | `FileReviewPane` | Diff hunks and line counts for a file that was collapsed by default (large, generated, or lockfile) | On demand when **Load anyway** is clicked |
| `GET /ui/file?snapshot&path&side` | `FileReviewPane` | Full file contents from Base or the current snapshot | On demand when viewing an unchanged file or expanding hidden diff context |
| `POST /ui/threads` | `NewThreadComposer` | Opens a new Workspace Thread or Line Thread with an initial Draft Comment; returns `{ review, threads, waitingOnReviewer }` | When saving a new Thread |
| Comment & Draft-status routes | `ThreadCard` (and `WorkspaceShell` `r` shortcut) | Adds (with optional atomic `pendingStatus` for **Comment & resolve / reopen**), edits, or deletes Draft Comments; sets or undoes drafted Resolve/Reopen; uniformly returns `{ review, threads, waitingOnReviewer }` | When interacting with an individual Thread |

---

## 3. Component Catalog

Each component below separates **User-visible behavior** (what the Reviewer sees and can do) from **Props, wiring & API** (what props it accepts and passes down, shared context, server endpoints, and any TypeScript types it introduces).

### Step 1: Root Screen Frame & Session Coordinator

#### `WorkspaceShell`
Top-level screen frame, blocking-screen gate, layout shell, modal/drawer coordinator, and global keyboard shortcut handler.

- **User-visible behavior:**
  - **Initial load & blocking error screens:** While the first snapshot loads, shows a full-screen loading state; if loading fails, shows a blocking error screen with a retry action.
  - **Missing Base recovery screen:** If an active Review's pinned Base commit was pruned from Git (so diffs can no longer be computed), replaces the workspace with a blocking screen showing the missing Base SHA, explaining why diffs are unavailable, and offering a single **End Review and reload from HEAD** button.
  - **Main 3-column workspace:** Once a snapshot is loaded, shows the top toolbar across the full width, with the left navigation sidebar, a full-height single-target center stage, and an optional right-hand Threads drawer below it.
  - **Single-target center stage (defaults to Workspace):** Displays *either* the overall **Workspace** Threads view *or* a single file's diff/code view at a time—never stacked vertically—and defaults to **Workspace** on initial load and after **Complete Review**.
  - **Frozen snapshot until manual Reload:** Keeps the displayed diff and all Line Thread positions completely still while the Reviewer drafts, edits, resolves, or submits; only **Reload** (or completing a Review) pulls in new changes from disk and Author replies together.
  - **Browser tab unread badge:** Updates the browser tab title to `(<count>) lcr` whenever Open Threads are waiting on the Reviewer (clears the count when zero).
  - **Global keyboard shortcuts:** Supports `[`/`]` (previous/next changed or commented file), `n`/`p` (next/previous Thread across Workspace and files, jumping and scrolling directly to it), `r` (toggle drafted resolve on the focused Open Thread), `s` (**Submit** all Drafts), `Shift+R` (**Reload** from disk), `Ctrl/Cmd+P` (Quick Open file picker, unless disabled by too many untracked files), and `?` (keyboard shortcuts help dialog). Shortcuts are automatically paused while typing in an input, while a modal is open, or on a blocking screen.
  - **On-demand Quick Open file-list cache:** Fetches the repository's full non-ignored file list only when the Reviewer first opens Quick Open (`Ctrl/Cmd+P`), reuses it across subsequent Quick Open invocations, and clears it automatically on **Reload**.

- **Props, wiring & API:**
  - **Accepts:** None (root component).
  - **Internal state hooks:** Calls `useReviewSession` (snapshot fetching, Review/Thread state, navigation, tab title) and `useSnapshotTree` (lazy per-snapshot repository file-list cache for Quick Open).
  - **Passes down:**
    - To `ReviewHeader`: `workspaceName: string`, `reviewState: ReviewState`, `warnings: RepoWarnings`, `sessionActions: ReviewSessionActions`, `chrome: HeaderChromeControl`.
    - To `WorkspaceSidebar`: `files: readonly FileDiff[]`, `threads: readonly ThreadDto[]`, `navigation: SidebarNavigation`.
    - To `FileFinderModal` (when open): `tree: SnapshotTreeState`, `onSelectFile: (path: string) => void`, `onClose: () => void`.
    - To `ThreadDirectory` (when open): `threads: readonly ThreadDto[]`, `focusedThreadId: number | null`, `onSelectThread: (threadId: number) => void`, `onClose: () => void`.
    - To `WorkspaceOverview` (when viewing Workspace): `threads: readonly WorkspaceThreadDto[]`, `focus: ThreadFocus | null`.
    - To `FileReviewPane` (when viewing a file): `file: FileReviewTarget`, `snapshotRef: SnapshotRef`, `threads: readonly LineThreadDto[]`, `focus: ThreadFocus | null`.
  - **Shared context:** Provides `ReviewMutationContext` (`ReviewMutationContextValue`) once a valid snapshot is loaded; consumes none.
  - **Server API:** `GET /ui/snapshot` (app open, **Reload**, and after **Complete Review**), `GET /ui/tree?snapshot` (on demand via `SnapshotTreeState.load`), `POST /ui/submit` (**Submit** button and `s` shortcut), `POST /ui/review/complete` (**Complete Review** and missing-Base recovery), and Draft-resolve endpoint (`r` shortcut).
  - **Types provided:**

```ts
/**
 * The two Git references defining the exact "before" vs. "after" diff on screen.
 * Scopes on-demand file, tree, and collapsed-diff reads so they always match
 * the currently displayed snapshot. Changes only on initial load, **Reload**,
 * or after **Complete Review**.
 */
type SnapshotRef = {
  /**
   * "Before" Git commit (or empty-tree) SHA: the active Review's pinned Base
   * commit, or current `HEAD` when no Review has started yet. Updates when a
   * Review completes and reloads against `HEAD`.
   */
  readonly base: Sha;
  /**
   * Frozen "after" Git tree SHA capturing the working tree at the last load or
   * **Reload**. Empty string (`""`) when too many untracked files prevented
   * taking a snapshot.
   */
  readonly snapshot: Sha;
};

/**
 * Repository health conditions surfaced as top-of-page warning banners when
 * the working tree needs the Reviewer's attention. Refreshed on initial load
 * and **Reload**.
 */
type RepoWarnings = {
  /**
   * Workspace-relative paths of files with unresolved Git merge or rebase
   * conflicts, listed in the merge-conflict warning banner. Empty when clean.
   */
  readonly conflicts: readonly string[];
  /**
   * `true` when more than 5,000 untracked, non-ignored files exist in the
   * working tree (for example, a missing `.gitignore` leaving `node_modules/`
   * untracked). When `true`, the server skips snapshotting so it does not
   * stall: a warning banner appears, the diff is empty, Quick Open is
   * disabled, and existing Thread positions stay untouched.
   */
  readonly untrackedOverflow: boolean;
};

/**
 * Conversation state for the active Review. Updated on initial load,
 * **Reload**, and immediately after any Reviewer action (saving, editing, or
 * deleting a Draft, toggling Resolve/Reopen, **Submit**, or **Complete Review**).
 */
type ReviewState = {
  /**
   * Metadata for the active Review (pinned Base SHA and start time), or `null`
   * when no Review is active (which hides **Complete Review**). Becomes
   * non-null when the Reviewer creates the first Thread, and returns to `null`
   * when the Review completes or an unsubmitted Review's last Draft Thread is
   * deleted.
   */
  readonly review: ReviewSummary | null;
  /**
   * Every Workspace Thread and Line Thread in the active Review, including all
   * Comments, unsent Drafts, Open/Resolved status, and server-relocated line
   * ranges. Line positions only move on **Reload**; Reviewer actions update
   * Comments and statuses in place.
   */
  readonly threads: readonly ThreadDto[];
  /**
   * Count of Open Threads whose latest submitted Comment is from the Author
   * (so the Reviewer needs to respond); displayed as the unread badge in the
   * browser tab title (`(<count>) lcr`). Unsent Draft replies do not change
   * this count until **Submit**.
   */
  readonly waitingOnReviewer: number;
  /**
   * Total unsent Reviewer edits ready to be sent together on **Submit** (each
   * Draft Comment plus each drafted Resolve/Reopen toggle). Shown on the
   * **Submit** button (disabled at `0`) and in the **Complete Review**
   * confirmation dialog. Changes immediately as Drafts are created, edited,
   * deleted, toggled, or submitted.
   */
  readonly draftCount: number;
};

/**
 * Which destination is currently open in the main viewing area and highlighted
 * in the left sidebar. Changes when the Reviewer clicks **Workspace** or a
 * file, picks a file in Quick Open, jumps to a Thread, or uses next/previous
 * file and Thread shortcuts.
 */
type ActiveView =
  /** Overall **Workspace** Threads view for discussions not tied to a single file. */
  | { readonly kind: "workspace" }
  /** Single-file diff or full-file code view for the workspace-relative `path`. */
  | { readonly kind: "file"; readonly path: string };

/**
 * Target Thread to highlight and scroll into view. Updated whenever the
 * Reviewer clicks a Thread in the Threads drawer or steps through Threads with
 * keyboard shortcuts (`n`/`p`).
 */
type ThreadFocus = {
  /** Numeric `#id` of the Thread to highlight and scroll into view. */
  readonly threadId: number;
  /**
   * Incrementing jump counter so selecting the same Thread again still
   * re-scrolls back to it if the Reviewer has scrolled away.
   */
  readonly seq: number;
};

/**
 * On-demand list of all non-ignored repository files for the current snapshot.
 * Populated the first time the Reviewer opens Quick Open (`Ctrl/Cmd+P`),
 * reused until the next **Reload**, and reset automatically whenever a new
 * snapshot is loaded.
 */
type SnapshotTreeState = {
  /**
   * All non-ignored workspace-relative file paths in the current snapshot, or
   * `null` before Quick Open has been requested since the last **Reload**.
   */
  readonly files: readonly string[] | null;
  /** `true` while the repository file list is being fetched from the server. */
  readonly isLoading: boolean;
  /** Human-readable error message shown if fetching the file list failed, or `null`. */
  readonly error: string | null;
  /**
   * `true` when too many untracked files prevented taking a snapshot,
   * disabling Quick Open until the working tree is cleaned up and reloaded.
   */
  readonly isDisabled: boolean;
  /** Fetches the repository file list for the current snapshot (or retries after an error). */
  readonly load: () => Promise<void>;
};

/**
 * App-wide session actions owned by `WorkspaceShell` and shared between top-toolbar
 * buttons (`ReviewHeader`), global keyboard shortcuts (`Shift+R`, `s`), and
 * missing-Base recovery so all triggers share loading and error state.
 */
type ReviewSessionActions = {
  /** `true` while a manual **Reload** is in flight, disabling duplicate reload triggers. */
  readonly isReloading: boolean;
  /** `true` while **Submit** is in flight, disabling duplicate submit triggers. */
  readonly isSubmitting: boolean;
  /** `true` while **Complete Review** is in flight, disabling duplicate completion triggers. */
  readonly isCompleting: boolean;
  /** Human-readable error from the latest session action (`reload`, `submit`, or `completeReview`), or `null`. */
  readonly actionError: string | null;
  /** Re-snapshots the working tree from disk and pulls in new diffs and Author replies. */
  readonly reload: () => Promise<void>;
  /** Submits all Reviewer Draft Comments and drafted Resolve/Reopen changes in one batch. */
  readonly submit: () => Promise<void>;
  /** Ends the active Review (passing `confirm: true` after Open-Threads confirmation) and reloads from `HEAD`. */
  readonly completeReview: (confirm: boolean) => Promise<void>;
};

/**
 * Top-toolbar controls for opening and closing secondary panels and dialogs.
 */
type HeaderChromeControl = {
  /** `true` while the right-hand Threads triage drawer is visible. */
  readonly isThreadDrawerOpen: boolean;
  /** Opens or closes the right-hand Threads triage drawer. */
  readonly onToggleThreadDrawer: () => void;
  /** Opens the Quick Open (`Ctrl/Cmd+P`) fuzzy file picker dialog. */
  readonly onOpenFileFinder: () => void;
  /** Opens the keyboard shortcuts help dialog (`?`). */
  readonly onOpenShortcuts: () => void;
};

/**
 * Current navigation selection and actions for switching what is displayed in
 * the center stage.
 */
type SidebarNavigation = {
  /** Currently open destination (**Workspace** or a specific file), highlighted in the sidebar. */
  readonly activeView: ActiveView;
  /** Switches the center stage to the overall **Workspace** Threads view. */
  readonly onOpenWorkspace: () => void;
  /** Switches the center stage to the diff or full-file viewer for `path`. */
  readonly onOpenFile: (path: string) => void;
};

/**
 * The single file currently open in the center-stage viewer. Changes when the
 * Reviewer selects a different file or reloads the snapshot.
 */
type FileReviewTarget = {
  /** Workspace-relative path shown in the file viewer header. */
  readonly path: string;
  /**
   * Diff hunks, change status (added/modified/deleted/renamed/submodule/symlink),
   * and binary/collapsed metadata for a changed file; `null` when viewing an
   * unchanged file opened from Quick Open or the **Commented** sidebar group
   * (which loads full file text on demand instead).
   */
  readonly diff: FileDiff | null;
};

/**
 * Shared mutation helpers for creating Threads, saving/editing/deleting Drafts,
 * and toggling drafted Resolve/Reopen. Only changes when a new snapshot is
 * loaded (initial load, **Reload**, or after **Complete Review**).
 */
type ReviewMutationContextValue = {
  /** Current Base and working-tree SHAs sent when creating a new Line Thread. */
  readonly snapshotRef: SnapshotRef;
  /** Applies the updated Review and Threads returned by any Reviewer mutation without reloading the diff. */
  readonly applyReviewState: (next: ReviewerStateResponse) => void;
};
```

---

### Step 2: Top Chrome

#### `ReviewHeader`
Top toolbar, repository warning banners, manual Reload, batch Submission, and Complete Review flow.

- **User-visible behavior:**
  - Displays the Workspace name and current Review status (when a Review is active, shows its pinned Base commit; otherwise indicates that changes are being compared against current `HEAD`).
  - Offers top-bar actions: **Quick Open** (`Ctrl/Cmd+P`, disabled when too many untracked files prevented snapshotting), **Threads** drawer toggle with the total Thread count badge, **?** keyboard shortcuts button, **Reload** (disabled while a reload is in progress), **Submit** showing the pending Draft count (disabled when there are `0` Drafts), and **Complete Review** (shown only once a Review is active).
  - Shows top-of-page warning banners whenever the working tree has unresolved merge/rebase conflicts (listing the conflicted file paths) or exceeds the untracked-file limit.
  - Clicking **Submit** sends all unsent Draft Comments and drafted Resolve/Reopen changes together as one Submission and updates the Review counts and Threads in place without reloading the diff.
  - Clicking **Complete Review** ends the active Review and reloads fresh against current `HEAD`. If any Open Threads remain, first opens a confirmation dialog listing those Open Threads and noting how many unsubmitted Drafts will remain unsent.

- **Props, wiring & API:**
  - **Accepts:**
    - `workspaceName: string`
    - `reviewState: ReviewState`
    - `warnings: RepoWarnings`
    - `sessionActions: ReviewSessionActions`
    - `chrome: HeaderChromeControl`
  - **Passes down:** None (owns its own local confirmation dialog for **Complete Review**).
  - **Shared context:** None.
  - **Server API:** None directly (invokes `sessionActions.reload()`, `sessionActions.submit()`, and `sessionActions.completeReview(confirm)` owned by `WorkspaceShell`).

---

### Step 3: Navigation & Triage Panels

#### `WorkspaceSidebar`
Left navigation panel focused strictly on the overall Workspace conversation, changed files, and commented unchanged files.

- **User-visible behavior:**
  - Pins a **Workspace** entry at the top with its Workspace Thread count so overall Review discussions always have a clear home, highlighting whichever destination (**Workspace** or file) is currently open.
  - Displays a focused **Changed files** list (with Added / Modified / Deleted / Renamed / Submodule / Symlink status badges and per-file Thread counts), plus a separate **Commented** group for unchanged files that have Line Threads. (Opening arbitrary unchanged files uses **Quick Open** via `Ctrl/Cmd+P` or the top-bar button, keeping the sidebar compact and free of repository-tree state.)

- **Props, wiring & API:**
  - **Accepts:**
    - `files: readonly FileDiff[]` — Changed files in the current snapshot.
    - `threads: readonly ThreadDto[]` — All Threads in the active Review (for Workspace count, per-file badges, and the **Commented** unchanged-files group).
    - `navigation: SidebarNavigation` — Active view and click handlers for **Workspace** and files.
  - **Passes down:** None (leaf component).
  - **Shared context:** None.
  - **Server API:** None.

#### `FileFinderModal`
Keyboard-driven fuzzy file picker (`Ctrl/Cmd+P`) across all non-ignored files in the Workspace.

- **User-visible behavior:**
  - Opens as a centered search dialog focused on the query input, letting the Reviewer fuzzy-search every non-ignored file in the repository, move through matches with arrow keys, press Enter (or click) to open a file in the center stage, or press Escape to dismiss.
  - On first use in a snapshot, fetches the repository file list on demand with a loading indicator (or an error with retry). If the Reviewer already opened Quick Open since the last **Reload**, results appear immediately with no wait.

- **Props, wiring & API:**
  - **Accepts:**
    - `tree: SnapshotTreeState` — Per-snapshot repository file-list cache.
    - `onSelectFile: (path: string) => void`
    - `onClose: () => void`
  - **Passes down:** None (leaf component).
  - **Shared context:** None.
  - **Server API:** None directly (calls `tree.load()` on open when `tree.files` is not yet loaded, or on retry).

#### `ThreadDirectory`
Collapsible right-hand drawer for triaging and jumping to Threads across the entire Review.

- **User-visible behavior:**
  - Lists every Workspace Thread and Line Thread with its `#id`, Open/Resolved status, Outdated badge, `Waiting on` badge (Reviewer or Author), location (`Workspace` or file path and line range), and a one-line preview of the latest Comment, highlighting whichever Thread is currently focused.
  - Lets the Reviewer filter by status (All / Open / Resolved), waiting role (All / Reviewer / Author), and Outdated-only, and sort by latest activity (default, making it easy to spot new Author replies) or Thread ID.
  - Clicking any Thread jumps the center stage to **Workspace** or that Thread's file and scrolls directly to the Thread.

- **Props, wiring & API:**
  - **Accepts:**
    - `threads: readonly ThreadDto[]` — All Threads in the active Review.
    - `focusedThreadId: number | null` — Currently focused Thread `#id`, if any.
    - `onSelectThread: (threadId: number) => void`
    - `onClose: () => void`
  - **Passes down:** None (leaf component).
  - **Shared context:** None.
  - **Server API:** None.

---

### Step 4: Center Stage & Conversation Cards

#### `WorkspaceOverview`
Center-stage view for overall Review conversations not tied to a specific file.

- **User-visible behavior:**
  - Displays a **New Workspace Thread** button that opens an inline composer to start a Review-wide discussion, followed by all existing Workspace Threads (or a concise empty state when none exist yet).
  - Automatically scrolls to and highlights a Workspace Thread when the Reviewer jumps to it from the Threads drawer or keyboard shortcuts.

- **Props, wiring & API:**
  - **Accepts:**
    - `threads: readonly WorkspaceThreadDto[]` — Pre-filtered Workspace Threads.
    - `focus: ThreadFocus | null` — Jumped-to Thread target.
  - **Passes down:**
    - To each `ThreadCard`: `thread: ThreadDto`, `isFocused?: boolean`.
    - To `NewThreadComposer` (when composing): `target: NewThreadTarget` (`{ kind: "workspace" }`), `onClose: () => void`.
  - **Shared context:** None directly consumed (its `ThreadCard` and `NewThreadComposer` children read `ReviewMutationContext`).
  - **Server API:** None.
  - **Types provided:**

```ts
/**
 * Where a newly composed Thread will attach when the Reviewer saves its
 * initial Draft.
 */
type NewThreadTarget =
  /** Attaches to the overall **Workspace** conversation list. */
  | { readonly kind: "workspace" }
  /** Attaches inline to an inclusive 1-based line range on a specific file and diff side. */
  | {
      readonly kind: "line";
      /** Workspace-relative path of the file being commented on. */
      readonly path: string;
      /** Diff side selected by the Reviewer: `"base"` (before / deleted side) or `"work"` (after / working-tree side). */
      readonly side: Side;
      /** 1-based inclusive first line of the selected range. */
      readonly start: number;
      /** 1-based inclusive last line of the selected range. */
      readonly end: number;
    };
```

#### `FileReviewPane`
Self-contained single-file diff, full-file code viewer, and inline Line Thread host.

- **User-visible behavior:**
  - Displays the selected file's header and a **Unified** / **Split** layout toggle. Across file switches within the same snapshot, remembers the Reviewer's **Unified** / **Split** preference plus any already-fetched unchanged-file text and **"Load anyway"** diffs (clearing that content cache on **Reload**), while resetting transient line selections, unsaved open composers, and expanded context gaps on file switch.
  - Handles every file state clearly in one view:
    - **Normal changed file:** Shows diff hunks with syntax highlighting and clickable context expanders to reveal hidden unchanged lines above, between, or below hunks on demand, staying responsive even on multi-thousand-line files.
    - **Collapsed changed file (lockfile, generated, or large diff):** Shows why the diff is collapsed, how many Threads/Comments exist on the file (without rendering Thread cards while collapsed), and a **Load anyway** button to expand its hunks and inline Threads on demand.
    - **Binary or submodule change:** Shows a non-text change summary with the count of Threads/Comments on the file (collapsed by default, with a **Show threads** toggle when Threads exist so the Reviewer can expand and read/resolve them).
    - **Unchanged file (opened from Quick Open or the Commented sidebar group):** Loads and displays the full file text on demand (starting collapsed with the Thread/Comment count and a **Load anyway** confirmation for oversized files) so the Reviewer can read and comment on any line in the repository.
  - Lets the Reviewer click or Shift-click line numbers on either the Base (before) or working-tree (after) side to select a single line or range and open an inline composer right below those lines.
  - **Spatial Thread placement (when expanded — no top-of-file dump strip):** Places every Line Thread in top-to-bottom file order using its relocated or last-known position (`curStart..curEnd` on `side`) and the file's line counts (`oldLineCount` / `newLineCount`):
    1. **Target line is visible in a loaded diff hunk (or expanded gap):** Renders `ThreadCard` inline directly below `curEnd` (including `Outdated` Threads whose last-known `curEnd` falls inside that hunk, shown with their `Outdated` badge and original code excerpt).
    2. **Target line falls inside an unloaded/unexpanded gap between, above, or below diff hunks:** Renders `ThreadCard` right in that unexpanded gap's area below the `"Expand N lines"` row (and moves it under exact line `curEnd` if the Reviewer expands that gap).
    3. **Target line exceeds the file's current length** (`curEnd > fileLength`, including `0` when a working-tree file was deleted or emptied): Renders `ThreadCard` at the **bottom** of the file.
  - Supports file-local keyboard navigation (`j`/`k` to step between diff hunks, `c` to start a Line Thread on the currently highlighted hunk) and automatically scrolls to a jumped-to Thread once the file's rows are ready.
  - Internally modularized into 4 focused units under `src/ui/file-review/` (pure row builder, on-demand loader & highlighter hook, virtualized diff viewport, and thin `FileReviewPane` shell).

- **Props, wiring & API:**
  - **Accepts:**
    - `file: FileReviewTarget` — Selected file path and diff metadata (`diff` is `null` for unchanged files).
    - `snapshotRef: SnapshotRef` — Base and snapshot SHAs scoping on-demand file and diff reads.
    - `threads: readonly LineThreadDto[]` — Pre-filtered Line Threads for this file.
    - `focus: ThreadFocus | null` — Jumped-to Thread target.
  - **Passes down:**
    - To each `ThreadCard`: `thread: ThreadDto`, `isFocused?: boolean`.
    - To `NewThreadComposer` (when composing on a line range or hunk): `target: NewThreadTarget` (`{ kind: "line", path, side, start, end }`), `onClose: () => void`.
  - **Shared context:** None directly consumed (its nested `ThreadCard` and `NewThreadComposer` children read `ReviewMutationContext`, avoiding callback drilling through diff rows).
  - **Server API:** `GET /ui/diff/file?snapshot&path` (on **Load anyway** for collapsed diffs), `GET /ui/file?snapshot&path&side` (for expanding hidden context or viewing unchanged files).

#### `ThreadCard`
Self-contained Thread conversation card used identically for Workspace Threads and inline Line Threads.

- **User-visible behavior:**
  - Displays Thread metadata: `#id`, line-range badge (for Line Threads), Open/Resolved status, `Waiting on` indicator (Reviewer or Author), who resolved it and when, and—if Outdated—an Outdated badge along with the original commented code excerpt.
  - Renders Markdown Comments safely (raw HTML disabled, fenced code blocks syntax-highlighted).
  - Provides inline **Edit** and **Delete** controls on the Reviewer's unsent Draft Comments; deleting the only Draft Comment on a never-submitted Thread removes that Thread immediately (and ends an unsubmitted Review if it was the last Thread).
  - Provides a reply box (**Add Draft**, plus single-request **Comment & resolve** / **Comment & reopen** actions) and standalone **Resolve** / **Reopen** buttons that stage a `"Will resolve/reopen on Submit"` badge with **Undo**.
  - Every Draft edit or status toggle updates the Thread card and header Draft count immediately without reloading the diff or shifting line numbers.

- **Props, wiring & API:**
  - **Accepts:**
    - `thread: ThreadDto`
    - `isFocused?: boolean`
  - **Passes down:** None (leaf component).
  - **Shared context:** Consumes `ReviewMutationContext` (`applyReviewState`).
  - **Server API:** Comment create/edit/delete routes and pending Resolve/Reopen routes.

#### `NewThreadComposer`
Self-contained inline form for starting a new Workspace Thread or Line Thread.

- **User-visible behavior:**
  - Shows a clear header indicating where the Thread will attach (e.g., `Workspace` or `work L12–L16`), a Markdown input, and Save / Cancel buttons (`Ctrl/Cmd+Enter` to save as a Draft, `Escape` to cancel).
  - On save, closes the composer and immediately displays the new Draft Thread in place (updating the header Draft count and starting a Review if one wasn't active yet) without reloading the diff.

- **Props, wiring & API:**
  - **Accepts:**
    - `target: NewThreadTarget` — Attachment target (`workspace` or `line`).
    - `onClose: () => void`
  - **Passes down:** None (leaf component).
  - **Shared context:** Consumes `ReviewMutationContext` (`snapshotRef`, `applyReviewState`).
  - **Server API:** `POST /ui/threads`.

---

## 4. Proposed Backend & Dependency Simplifications

Moving to manual Reload alongside the UI redesign lets us simplify both the server and frontend stack:

| Area | Proposed Change | Why It Simplifies the System |
|---|---|---|
| **Remove SSE, `EventBus`, Watcher, and `chokidar`** (`GET /api/v1/ui/events`, `event-bus.ts`, `src/server/io/watch/`, `src/ui/events/`) | Delete the SSE endpoint, in-process `EventBus`, filesystem watcher (`chokidar`), and browser `EventSource` client. Drop `@tanstack/react-query` in favor of plain `fetch` + React state. | Every server route becomes pure synchronous request → response; eliminates background file watching, `.gitignore` refresh hooks, Linux `inotify` limits, and SSE query-invalidation plumbing. |
| **Single-request snapshot load** (`GET /api/v1/ui/snapshot`, replacing `GET /api/v1/ui/diff` and `GET /api/v1/ui/state`) | Snapshots the working tree, records the snapshot timestamp, updates stored UI Thread positions to match any Author edits in that snapshot, and returns both the diff (including `oldLineCount` / `newLineCount` already computed during blob inspection in `git-vcs.ts`) *and* the full Review/Threads state in one response. | Opening the app and clicking **Reload** require just one HTTP request, code diffs + Author replies always update together from the same moment, and `FileReviewPane` knows exact gap lengths and EOF boundaries without fetching full files first. |
| **Turn-based snapshot positions & uniform state return on Reviewer mutations** (`/api/v1/ui/*` mutations & `lcr agent *`) | Anchor relocation runs *only* on `GET /ui/snapshot`. `lcr agent *` serves Threads directly from that UI snapshot—returning the Review's pinned Base commit SHA, the UI snapshot timestamp, and the snapshot code excerpt with no live-disk relocation. Every Reviewer mutation (`POST /ui/threads`, comment create/edit/delete, pending-status set/clear, `POST /ui/submit`) uniformly returns `{ review, threads, waitingOnReviewer }`, and `POST /ui/threads/:id/comments` accepts an optional `pendingStatus` so **Comment & resolve / reopen** runs in one atomic request. | Eliminates `GET /api/v1/ui/state`, removes live-disk sync/relocation from Agent CLI commands, keeps Thread line numbers frozen to the displayed snapshot, and avoids multi-request UI actions or client-side lifecycle duplication. |
| **Server-side code slicing on Thread creation** (`POST /api/v1/ui/threads`) | For Line Threads, accept `{ base, snapshot, path, side, start, end, body }` and let the server read the anchored lines and 3-line surrounding context from Git (`snapshot` or `base`). | Removes line-slicing and context-extraction logic from `FileReviewPane` and skips a redundant Git working-tree sync when saving a Draft Thread. |
| **Fail-fast missing-Base handling** (`git-vcs.ts`, `anchors.ts`, `review-service.ts`, `/api/v1/agent/*`) | Check `baseExists` *before* building a working-tree snapshot; short-circuit `GET /ui/snapshot` with `base-missing` (no snapshot tree or partial relocation), remove `AnchorSource.baseAvailable` from `anchors.ts`, and fail `lcr agent *` requests with `409 base-missing` instructing the Reviewer to end the Review in the UI. | Eliminates degraded `base-missing` UI views/banners, partial working-tree-only relocation when Base is gone, and half-blind agent responses—reusing `POST /ui/review/complete` for recovery with zero new endpoints. |

> **Spec updates on execution:** Because removing live updates, the Reload banner, the sidebar Full tree toggle, and degraded missing-Base mode revises `PRD.md` (§1, §6.7, D6, S4, U1, U4, DS5, §11), `DESIGN.md` (§2, §3, §5.1–§5.3, §5.5, §5.6, §7), and `API.md` (`GET /ui/events`, `GET /ui/state`, `GET /ui/diff`, mutation responses, `409 base-missing` on `/agent/*`), those specs will be updated alongside the implementation per `AGENTS.md`.
