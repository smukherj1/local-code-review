# Implementation Plan — Clean-Slate UI & Backend Simplification

**Status:** Planned  
**Design spec:** [simplifications.md](./simplifications.md)  
**Domain specs:** [PRD](../specs/PRD.md) · [DESIGN](../specs/DESIGN.md) · [API](../specs/API.md) · [GLOSSARY](../../GLOSSARY.md)

This plan breaks the clean-slate rebuild in [simplifications.md](./simplifications.md) into 16 small, reviewable milestones grouped into four phases:

1. **Phase 0 (M1–M2) — Clean-Slate Teardown:** Remove obsolete UI code, SSE/EventBus/watcher plumbing, and dropped dependencies (`@tanstack/react-query`, `chokidar`) up front, leaving a minimal blank `WorkspaceShell` and enforcing the new `src/ui/` module boundaries.
2. **Phase 1 (M3–M6) — Incremental Backend & API Simplifications:** Land each backend/API change in its own self-contained milestone with full unit and integration test coverage before rebuilding the UI on top of the final contracts.
3. **Phase 2 (M7–M15) — Top-Down UI Rebuild:** Grow the UI incrementally from the blank root shell (`WorkspaceShell`) down through chrome (`ReviewHeader`), navigation (`WorkspaceSidebar`, `FileFinderModal`, `ThreadDirectory`), conversation leaves (`ThreadCard`, `NewThreadComposer`), center-stage views (`WorkspaceOverview`, `FileReviewPane`), and global keyboard shortcuts.
4. **Phase 3 (M16) — End-to-End Verification & Spec Updates:** Replace the Playwright e2e suite for the manual-reload workflow and update all domain specs per `AGENTS.md`.

### Guiding Principles

- **Keep every milestone green:** Every milestone ends with `npm run verify` (`typecheck`, `lint`, `boundaries`, `test`, `build`, `e2e`) passing.
- **UI teardown before backend teardown:** Removing the old UI first prevents backend API changes from fighting obsolete React Query hooks, SSE listeners, and old UI tests.
- **Small, single-concern diffs:** Each milestone touches one coherent vertical slice or UI module so reviews stay fast and focused.
- **Preserve proven leaf utilities:** `src/ui/highlight/` and `Markdown` (relocated to `src/ui/markdown/`) are already clean, CSP-safe, and well-tested—keep them intact instead of rewriting them.

---

## Milestone Checklist

- [ ] **M1** — Phase 0: UI clean-slate teardown, `markdown/` relocation, blank `WorkspaceShell`, UI boundaries
- [ ] **M2** — Phase 0: Backend teardown — remove SSE, `EventBus`, watcher, `chokidar`, `vcs.ignoredDirs()`
- [ ] **M3** — Phase 1: Fail-fast missing-Base & per-file line counts (`oldLineCount` / `newLineCount`)
- [ ] **M4** — Phase 1: Unified `GET /api/v1/ui/snapshot` & snapshot metadata persistence (SQLite v2)
- [ ] **M5** — Phase 1: Uniform Reviewer mutations, atomic `pendingStatus`, server-side code slicing on `POST /ui/threads`
- [ ] **M6** — Phase 1: Snapshot-scoped `/api/v1/agent/*`, fail-fast `409 base-missing`, & CLI formatter
- [ ] **M7** — Phase 2: Root frame & session coordinator (`WorkspaceShell`, `useReviewSession`, blocking screens)
- [ ] **M8** — Phase 2: Top chrome (`ReviewHeader`, warning banners, `CompleteReviewDialog`)
- [ ] **M9** — Phase 2: Navigation — `WorkspaceSidebar`, `useSnapshotTree`, & `FileFinderModal`
- [ ] **M10** — Phase 2: Navigation — `ThreadDirectory` right-hand triage drawer
- [ ] **M11** — Phase 2: Conversation leaves (`ThreadCard`, `NewThreadComposer`, `ReviewMutationContext`)
- [ ] **M12** — Phase 2: Center stage — `WorkspaceOverview`
- [ ] **M13** — Phase 2: Center stage — `FileReviewPane` pure row builder (`diff-rows.ts`)
- [ ] **M14** — Phase 2: Center stage — `FileReviewPane` loader, virtualized viewport, & inline Threads
- [ ] **M15** — Phase 2: Global keyboard shortcuts & shortcuts help dialog
- [ ] **M16** — Phase 3: Playwright e2e suite, domain spec updates, & final verification

---

## Phase 0 — Clean-Slate Teardown

### M1: UI Clean-Slate Teardown, `markdown/` Relocation, Blank `WorkspaceShell`, & UI Boundaries

**Goal:** Remove all legacy UI screens, React Query hooks, and SSE client code; preserve `highlight/` and `markdown/`; establish the new `src/ui/` folder boundaries; and mount a blank `WorkspaceShell` so the SPA still builds and serves cleanly.

**Changes:**
- **Dependencies:** Remove `@tanstack/react-query` from `package.json` and update `bun.lock`.
- **Delete legacy UI:**
  - `src/ui/events/` (`useUiEvents.ts`, `useUiEvents.test.tsx`, `index.ts`)
  - `src/ui/api/hooks.ts`, `src/ui/api/hooks.test.tsx` (update `src/ui/api/index.ts` to export only `client.ts`)
  - `src/ui/App.tsx`, `src/ui/App.module.css`, `src/ui/App.test.tsx`
  - All files in `src/ui/components/` **except** `Markdown.*`: `CompleteReviewDialog.*`, `Composer.*`, `diff-model.ts`, `DiffView.*`, `FileSidebar.*`, `FuzzyFinder.*`, `KeyboardShortcuts*`, `LineGutter.*`, `ReloadBanner.*`, `RepoStateBanners.*`, `SubmitBar.*`, `ThreadCard.*`, `ThreadPanel.*`, `WorkspaceThreads.*`.
- **Relocate leaf utility:** Move `src/ui/components/Markdown.tsx`, `Markdown.module.css`, and `Markdown.test.tsx` into `src/ui/markdown/` with an `index.ts` barrel; remove the empty `src/ui/components/` directory.
- **Blank root shell:**
  - Create `src/ui/shell/WorkspaceShell.tsx` and `src/ui/shell/index.ts` rendering a minimal placeholder root container (no API calls or state yet).
  - Update `src/ui/main.tsx` to drop `QueryClientProvider` and render `<WorkspaceShell />` directly (keeping `./global.css` imported so Vite continues emitting both JS and CSS assets).
- **Enforce `src/ui/` boundaries in `.dependency-cruiser.cjs`:**
  - `src/ui/shell/` → may import `src/ui/{shell,header,navigation,workspace,file-review,threads,api,highlight,markdown}/` and `src/shared/`.
  - `src/ui/header/`, `src/ui/navigation/`, `src/ui/threads/` → may only import their own folder, leaf utilities (`api/`, `highlight/`, `markdown/`), and `src/shared/`.
  - `src/ui/workspace/`, `src/ui/file-review/` → may only import their own folder, `src/ui/threads/`, leaf utilities, and `src/shared/`.
  - `src/ui/api/`, `src/ui/highlight/`, `src/ui/markdown/` → may not import any feature folder (`shell/`, `header/`, `navigation/`, `workspace/`, `file-review/`, `threads/`).

**Tests & Verification:**
- Add negative fixture tests for the new `src/ui/` feature-folder rules in `tests/integration/boundaries.test.ts`.
- Remove obsolete legacy-UI Playwright tests from `tests/e2e/review-flow.test.ts` (to be replaced in M16; `server.test.ts`, `binary.test.ts`, and `packaging.test.ts` remain active).
- Temporarily relax the Shiki multi-chunk assertion in `tests/integration/ui-bundle.test.ts` (`jsFiles.length >= 1` with a `TODO(M11)` note) until `ThreadCard` imports `markdown/` in M11; keep all external-URL SEC4 checks active.
- Run `npm run verify`.

---

### M2: Backend Teardown — Remove SSE, `EventBus`, File Watcher, `chokidar`, & `vcs.ignoredDirs()`

**Goal:** Eliminate all background filesystem watching and server-push plumbing so every HTTP endpoint is pure request → response.

**Changes:**
- **Dependencies:** Remove `chokidar` from `package.json` and update `bun.lock`.
- **Delete modules & tests:**
  - `src/server/io/watch/` (`watcher.ts`, `index.ts`)
  - `src/server/services/event-bus.ts`
  - `tests/integration/watcher.test.ts`
- **Shared contracts (`src/shared/ui-api.ts`, `src/shared/index.ts`):** Remove `UiEventSchema` and `UiEvent`.
- **VCS (`src/server/io/vcs/types.ts`, `src/server/io/vcs/git-vcs.ts`):** Remove `ignoredDirs()` / `listIgnoredDirs()` (only used by the watcher).
- **Services (`src/server/services/index.ts`, `src/server/services/review-service.ts`):** Remove `EventBus` exports, `ReviewServiceOptions.bus`, and all `bus.publish(...)` calls.
- **HTTP & Server Entrypoint:**
  - `src/server/http/ui-routes.ts`: Remove `bus` parameter, `GET /api/v1/ui/events`, and `handleUiEvents`.
  - `src/server/http/app.ts`: Remove `bus?: EventBus` from `AppServices`; register UI routes whenever `services.review !== undefined`.
  - `src/server/main.ts`: Remove `createEventBus`, `startWatcher`, and watcher/bus shutdown hooks.

**Tests & Verification:**
- Update integration tests (`agent-api.test.ts`, `reviewer-api.test.ts`, `review-service.test.ts`, `repo-states.test.ts`, `status-and-complete.test.ts`, `reviewability.test.ts`, `full-file-and-tree.test.ts`, `sync-relocation.test.ts`) to drop `createEventBus()` wiring and remove SSE assertions.
- Run `npm run verify`.

---

## Phase 1 — Incremental Backend & API Simplifications

### M3: Fail-Fast Missing-Base & Per-File Line Counts (`oldLineCount` / `newLineCount`)

**Goal:** Short-circuit VCS syncs immediately when the pinned Base commit is gone, simplify pure anchor relocation accordingly, and expose per-file line counts so the UI knows exact gap lengths and EOF boundaries without fetching full files first.

**Changes:**
- **Fail-fast missing-Base in VCS (`src/server/io/vcs/git-vcs.ts`):**
  - In `syncWorkspaceSnapshot`, run `checkBaseTreeExists(workspace, gitEnv, base)` **before** resetting the scratch index, counting untracked files, staging blobs, or writing a tree.
  - When `!baseAvailable`, return immediately: `{ base, snapshot: "", diff: { kind: "base-missing" }, renames: new Map(), conflicts: [], untrackedOverflow: false }`.
- **Simplify pure anchor relocation (`src/server/review/anchors.ts`):**
  - Remove `baseAvailable: boolean` from `AnchorSource`. Base-side anchors always stay at their pinned range with `outdated: false` (relocation is never invoked when Base is missing).
  - In `src/server/services/review-service.ts` (`syncAndRelocate`), skip candidate blob reads and relocation when `diff.diff.kind === "base-missing"`.
- **Per-file line counts (`src/shared/diff.ts`, `src/shared/ui-api.ts`, `src/server/io/vcs/git-vcs.ts`, `src/server/services/review-service.ts`):**
  - Add `readonly oldLineCount?: number` and `readonly newLineCount?: number` to `FileDiff` and `DiffFileResponse`.
  - In `git-vcs.ts`, preserve the `lineCount` already computed by `batchInspectBlobs` in `classifyRawEntries` (`0` for `isZeroSha` on added/deleted sides) and attach `oldLineCount` / `newLineCount` to every `"ok"` `FileDiff` entry.
  - In `diffSingleFile` ("Load anyway"), compute and attach `oldLineCount` / `newLineCount` from the already-read `baseContent` and `workContent` text blobs (`0` when `missing`), and forward them in `loadDiffFile` (`DiffFileResponse`).

**Tests & Verification:**
- Update `src/server/review/anchors.test.ts` (remove `baseAvailable` cases).
- Update `tests/integration/vcs.test.ts`, `tests/integration/reviewability.test.ts`, and `tests/integration/repo-states.test.ts` to assert fail-fast missing-Base (`snapshot === ""`, no partial relocation) and accurate `oldLineCount` / `newLineCount` across added, modified, deleted, renamed, empty, and "Load anyway" files.
- Run `npm run verify`.

---

### M4: Unified `GET /api/v1/ui/snapshot` & Snapshot Metadata Persistence (SQLite v2)

**Goal:** Replace `GET /api/v1/ui/diff` and `GET /api/v1/ui/state` with a single `GET /api/v1/ui/snapshot` endpoint that returns workspace metadata, frozen diff, repo warnings, and freshly relocated Review/Thread state together, while persisting the UI snapshot timestamp and relocated code context in SQLite so `lcr agent *` can read directly from the UI snapshot without live-disk syncs.

**Changes:**
- **SQLite schema migration v2 (`src/server/storage/migrations.ts`, `types.ts`, `rows.ts`, `store.ts`):**
  - Bump `LATEST_SCHEMA_VERSION = 2` with an additive migration:
    - `reviews`: add `last_snapshot_at INTEGER` (nullable; epoch ms of the latest UI snapshot for this Review).
    - `threads`: add `cur_context_before TEXT` and `cur_context_after TEXT` (nullable JSON arrays on `line` threads; updated alongside `cur_path`/`cur_start`/`cur_end`/`outdated` on relocation so the snapshot excerpt survives server restarts even when `<dataDir>/objects` is wiped).
  - Extend `Relocation` (`src/shared/anchor.ts`) or `StoreTx.setPositions` + add `StoreTx.setReviewSnapshotAt(reviewId, snapshotAt)` to persist `curContextBefore`, `curContextAfter`, and `lastSnapshotAt` inside the existing single relocation transaction.
- **Shared contracts (`src/shared/ui-api.ts`, `src/shared/index.ts`):**
  - Replace `DiffResponse` and `ThreadPosition` / `ThreadPositionSchema` with `SnapshotResponse`:
    ```ts
    type SnapshotResponse = {
      readonly workspaceName: string;
      readonly base: Sha;
      readonly snapshot: Sha;
      readonly snapshotAt: number;
      readonly diff: DiffResult;
      readonly conflicts: readonly string[];
      readonly untrackedOverflow: boolean;
      readonly review: ReviewSummary | null;
      readonly threads: readonly ThreadDto[];
      readonly waitingOnReviewer: number;
    };
    ```
  - Keep `ReviewerStateResponse` (`{ review, threads, waitingOnReviewer }`) for Reviewer mutation responses (M5).
- **Service & HTTP (`src/server/services/review-service.ts`, `src/server/http/ui-routes.ts`, `src/server/main.ts`):**
  - Add `workspaceName: string` to `ReviewServiceOptions` (passed as `path.basename(workspace.path)` in `src/server/main.ts`).
  - Replace `reviewer.getDiff()` and `reviewer.getState()` with `reviewer.getSnapshot(): Promise<SnapshotResponse>`:
    - Runs serialized `syncAndRelocate`, slices `curContextBefore` / `curContextAfter` from the already-loaded `snapshotFiles` for each non-outdated `"work"` Line Thread, updates `last_snapshot_at` on the active Review, caches the loaded snapshot's `base`, `snapshot`, `snapshotAt`, and `basePaths` in `loadedDiffCache`, and returns diff + `loadReviewerState` in one response.
    - When `diff.kind === "base-missing"`, skips relocation and still returns `{ review, threads, waitingOnReviewer }` alongside `diff: { kind: "base-missing" }` so the UI can show the missing-Base recovery screen.
  - Ensure `readSnapshotFile` (`GET /ui/file?side=base`) uses `loadedDiffCache.current?.base` when no Review is active (matching `loadDiffFile`) so Base reads always stay scoped to the displayed snapshot.
  - Replace `GET /api/v1/ui/diff` and `GET /api/v1/ui/state` routes with `GET /api/v1/ui/snapshot`.
- **UI API client (`src/ui/api/client.ts`):** Replace `fetchDiff` and `fetchReviewState` with `fetchSnapshot()`.

**Tests & Verification:**
- Add migration v1 → v2 tests in `tests/integration/storage.test.ts`.
- Update `tests/integration/http-security.test.ts` (`/api/v1/ui/state` → `/api/v1/ui/snapshot`).
- Update `tests/integration/reviewer-api.test.ts`, `review-service.test.ts`, `repo-states.test.ts`, `reviewability.test.ts`, `full-file-and-tree.test.ts`, `status-and-complete.test.ts`, `sync-relocation.test.ts`, and `agent-api.test.ts` to call `GET /api/v1/ui/snapshot` and assert single-request diff + state consistency.
- Run `npm run verify`.

---

### M5: Uniform Reviewer Mutations, Atomic `pendingStatus`, & Server-Side Code Slicing

**Goal:** Simplify every Reviewer mutation route so the browser sends minimal inputs (no client-side line slicing) and every mutation returns uniform `{ review, threads, waitingOnReviewer }` without re-syncing Git.

**Changes:**
- **Server-side code slicing on `POST /api/v1/ui/threads`:**
  - Update `CreateThreadRequestSchema` (`src/shared/ui-api.ts`) for `kind: "line"` to accept `{ kind: "line", base, snapshot, path, side, start, end, body }` (removing `basePath`, `snapshot: string[]`, `contextBefore`, `contextAfter`).
  - In `createThreadWithReview` (`src/server/services/review-service.ts`):
    - Resolve `basePath` from `loadedDiffCache` (falling back to checking `effectiveBase` in Git).
    - Read the target blob from Git via `vcs.readFile(treeish, targetPath, { force: true })` where `side === "base"` reads from `effectiveBase` at `resolvedBasePath ?? input.path` (handling renamed files) and `side === "work"` reads from `input.snapshot` at `input.path`.
    - Slice `start..end` plus up to `ANCHOR_CONTEXT_LINES` (3) lines before and after; reject missing/binary blobs or out-of-range line numbers cleanly (`400 invalid-request` / `404 not-found`).
    - Initialize `curContextBefore` / `curContextAfter` from the sliced context, and initialize `reviews.last_snapshot_at` from `loadedDiffCache.current?.snapshotAt ?? timestamp` when starting a new Review.
    - **Remove the post-insert `syncAndRelocate` call** (no redundant Git sync when saving a Draft).
- **Atomic `Comment & resolve / reopen` on `POST /api/v1/ui/threads/:id/comments`:**
  - Add optional `pendingStatus?: PendingStatusChange` to `AddCommentRequestSchema`.
  - In `addDraftComment`, if `pendingStatus` is set, validate with `checkPendingStatus(...)` and call `tx.setPendingStatus(threadId, pendingStatus)` inside the same SQLite transaction (rolling back both if invalid).
- **Uniform `ReviewerStateResponse` return shape:**
  - Return `loadReviewerState(store)` (`{ review, threads, waitingOnReviewer }`) from:
    - `POST /api/v1/ui/threads` (201)
    - `POST /api/v1/ui/threads/:id/comments` (201)
    - `PATCH /api/v1/ui/comments/:id` (200)
    - `DELETE /api/v1/ui/comments/:id` (200)
    - `PUT /api/v1/ui/threads/:id/pending-status` (200)
    - `DELETE /api/v1/ui/threads/:id/pending-status` (200)
    - `POST /api/v1/ui/submit` (200)
  - Remove obsolete `DeleteCommentResponseSchema` / `DeleteCommentResponse` and `SubmitResponseSchema` / `SubmitResponse` from `src/shared/ui-api.ts` and `src/shared/index.ts`.
  - Keep `POST /api/v1/ui/review/complete` returning `CompleteReviewResponse` (`{ reviewId, completedAt }`) and `409 open-threads` on unconfirmed Open Threads.
- **UI API client (`src/ui/api/client.ts`):** Update signatures and return types of `createThread`, `addComment`, `editComment`, `deleteComment`, `setPendingStatus`, `clearPendingStatus`, and `submitReview` to match the final contracts.

**Tests & Verification:**
- Update `tests/integration/reviewer-api.test.ts`, `review-service.test.ts`, `status-and-complete.test.ts`, and `sync-relocation.test.ts` to test:
  - Server-side slicing on `work` and `base` sides (including renamed files, start/end boundary lines, and out-of-range/missing errors).
  - Atomic `addComment` + `pendingStatus` (success and transactional rollback on invalid state such as draft-only Thread or already-resolved Thread).
  - Uniform `ReviewerStateResponse` across all 7 mutation routes (including Review discard on deleting the last Draft Comment).
- Run `npm run verify`.

---

### M6: Snapshot-Scoped `/api/v1/agent/*`, Fail-Fast `409 base-missing`, & CLI Formatter

**Goal:** Align `AuthorService` and `lcr agent *` with the turn-based snapshot model: zero live-disk sync/relocation during Agent calls, fail-fast `409 base-missing` when Base was pruned, and expose pinned Base SHA + UI snapshot timestamp + snapshot excerpt to the Agent.

**Changes:**
- **Shared Agent API contracts (`src/shared/agent-api.ts`):**
  - Add `baseSha: string` and `snapshotAt: number | null` to `AuthorThreadSchema` (and/or `AuthorPendingResponseSchema` `items` variant so both `pending` and `show` carry the pinned Base commit and UI snapshot timestamp).
- **AuthorService (`src/server/services/review-service.ts`):**
  - Remove all `syncAndRelocate` / `vcs.sync()` calls and mutex acquisitions from `computeAuthorPending`, `getAuthorThread`, and `applyAuthorStatusChange`.
  - Add a shared `requireAvailableBase(vcs, review)` guard called at the start of `pending` (when a Review is active), `getThread`, `addComment`, `resolve`, and `reopen`: checks `await vcs.baseExists(review.baseSha)` and throws `ServiceError("base-missing", ...)` (HTTP `409 base-missing`) instructing the Author to ask the Reviewer to end the Review in the UI and reload from `HEAD`.
  - Build `AuthorThreadCode` purely from the stored UI snapshot state (`thread.outdated ? { snapshot: [...thread.snapshot] } : { before: [...thread.curContextBefore], lines: [...thread.snapshot], after: [...thread.curContextAfter] }`), with zero working-tree disk reads.
  - Attach `baseSha: review.baseSha` and `snapshotAt: review.lastSnapshotAt` to `AuthorThread` / `AuthorPendingResponse`.
- **CLI formatter (`src/cli/format.ts`):**
  - Display the Review's pinned Base SHA and UI snapshot timestamp (formatted as ISO-8601 UTC) in `formatPending` and `formatThread` output so the coding agent knows the exact snapshot moment the Reviewer saw.

**Tests & Verification:**
- Update `src/cli/format.test.ts` for Base SHA and snapshot timestamp formatting.
- Update `tests/integration/agent-api.test.ts`, `tests/integration/sync-relocation.test.ts`, and `tests/integration/repo-states.test.ts` to verify:
  - Editing files on disk after a UI snapshot does **not** shift Thread positions during `lcr agent pending` / `show` / `resolve` until the next `GET /ui/snapshot`.
  - Pruning the pinned Base commit makes all `/api/v1/agent/*` active-review endpoints fail with `409 base-missing`.
- Run `npm run verify`.

---

## Phase 2 — Top-Down UI Rebuild

Each UI milestone builds one layer of the component tree in [simplifications.md §3](./simplifications.md#3-component-catalog), keeping every component testable in isolation via Happy DOM + Testing Library (`npm test`) and manually inspectable in the browser via `lcr server start`.

### M7: Root Frame & Session Coordinator (`src/ui/shell/` + `ReviewMutationContext`)

**Goal:** Build the top-level `WorkspaceShell` and `useReviewSession` hook owning snapshot loading, Review/Thread state, blocking screens, tab unread badge, 3-column layout frame, and `ReviewMutationContext`.

**Changes:**
- **`src/ui/threads/ReviewMutationContext.ts` & `src/ui/threads/index.ts`:**
  - Define `SnapshotRef`, `ReviewMutationContextValue` (`{ snapshotRef, applyReviewState }`), `ReviewMutationContext`, and `useReviewMutation()` hook.
- **`src/ui/shell/types.ts`:**
  - Define packaged prop types from [simplifications.md §3](./simplifications.md#3-component-catalog): `RepoWarnings`, `ReviewState`, `ActiveView`, `ThreadFocus`, `ReviewSessionActions`, `HeaderChromeControl`, `SidebarNavigation`, `FileReviewTarget`, `SnapshotTreeState`.
- **`src/ui/shell/useReviewSession.ts`:**
  - Fetches `GET /api/v1/ui/snapshot` on mount and on `reload()`.
  - Tracks loading / load-error / loaded states, `isReloading`, `isSubmitting`, `isCompleting`, `actionError`.
  - Computes `draftCount` (Draft Comments + non-null `pendingStatus` across `threads`).
  - Owns `activeView` (defaults to `{ kind: "workspace" }` on initial load and after `completeReview` + `reload`), `focus: ThreadFocus | null` with incrementing `seq`, and `applyReviewState(next)` updating `review`, `threads`, `waitingOnReviewer` in place without touching the diff.
  - Updates `document.title` to `(<count>) lcr` when `waitingOnReviewer > 0` and `lcr` when `0`.
  - Implements `submit()` (`POST /ui/submit` → `applyReviewState`) and `completeReview(confirm)` (`POST /ui/review/complete` → resets `activeView` to `workspace` and triggers `reload()`; re-throws `409 open-threads` `UiApiError` so `ReviewHeader` can open its confirmation dialog).
- **`src/ui/shell/WorkspaceShell.tsx` & `WorkspaceShell.module.css`:**
  - Renders blocking screens:
    1. Initial full-screen loading state.
    2. Initial load error screen with **Retry** button.
    3. **Missing Base recovery screen** (`diff.kind === "base-missing"`): displays missing Base SHA, explains why diffs are unavailable, and offers a single **End Review and reload from HEAD** button (`completeReview(true)`).
  - Once loaded with `diff.kind === "ok"`, wraps the 3-column workspace layout (header slot, left sidebar slot, 100%-height center stage placeholder showing the active destination name, optional right drawer slot) in `ReviewMutationContext.Provider`.

**Tests & Verification:**
- Add `src/ui/shell/WorkspaceShell.test.tsx` covering initial load, error + retry, missing-Base blocking screen + recovery action, tab title badge, and default `Workspace` destination.
- Run `npm run verify`.

---

### M8: Top Chrome (`src/ui/header/`)

**Goal:** Build `ReviewHeader` with Workspace/Review status, toolbar actions, repository warning banners, and the **Complete Review** confirmation dialog, and wire it into `WorkspaceShell`.

**Changes:**
- **`src/ui/header/CompleteReviewDialog.tsx` & `.module.css`:**
  - Modal dialog listing remaining Open Thread `#id`s and unsubmitted `draftCount` with **Cancel** and **Complete Review anyway** actions (accessible `role="dialog"`, Escape to close).
- **`src/ui/header/ReviewHeader.tsx`, `ReviewHeader.module.css`, & `index.ts`:**
  - Accepts packaged props: `workspaceName`, `reviewState`, `warnings`, `sessionActions`, `chrome`.
  - Renders:
    - Workspace name + Review status (pinned Base short SHA when `review !== null`, otherwise `Comparing against HEAD`).
    - **Quick Open** (`Ctrl/Cmd+P`, disabled when `warnings.untrackedOverflow`), **Threads** toggle with total Thread count badge, **?** shortcuts button, **Reload** (disabled while `isReloading`), **Submit** with pending `draftCount` badge (disabled at `0` or while `isSubmitting`), and **Complete Review** (rendered only when `review !== null`).
    - Top-of-page warning banners for `warnings.conflicts` (listing conflicted paths), `warnings.untrackedOverflow`, and `sessionActions.actionError`.
  - Handles **Complete Review** click locally: calls `sessionActions.completeReview(false)`; on `UiApiError` with `code === "open-threads"`, opens `CompleteReviewDialog` which confirms via `sessionActions.completeReview(true)`.
- **Wire into `WorkspaceShell`:** Replace header slot placeholder with `<ReviewHeader />`.

**Tests & Verification:**
- Add `src/ui/header/ReviewHeader.test.tsx` covering status display, disabled states, warning banners, Submit/Reload triggers, and the Open-Threads confirmation dialog flow.
- Run `npm run verify`.

---

### M9: Navigation — Left Sidebar & Quick Open (`WorkspaceSidebar`, `useSnapshotTree`, `FileFinderModal`)

**Goal:** Enable full navigation across **Workspace**, changed files, commented unchanged files, and arbitrary repository files via Quick Open (`Ctrl/Cmd+P`).

**Changes:**
- **`src/ui/shell/useSnapshotTree.ts`:**
  - Lazy per-snapshot cache for `GET /api/v1/ui/tree?snapshot` returning `SnapshotTreeState` (`files`, `isLoading`, `error`, `isDisabled`, `load`).
  - Automatically resets cached `files` and `error` whenever `snapshotRef.snapshot` changes on **Reload**; sets `isDisabled = warnings.untrackedOverflow`.
- **`src/ui/navigation/WorkspaceSidebar.tsx` & `.module.css`:**
  - Accepts `files`, `threads`, `navigation` (`SidebarNavigation`).
  - Pinned **Workspace** item at the top with Workspace Thread count badge and active highlight.
  - **Changed files** list showing file path, status badge (Added / Modified / Deleted / Renamed / Submodule / Symlink), and per-file Thread count badge.
  - **Commented** group for unchanged files (not present in `files`) that have at least one Line Thread.
- **`src/ui/navigation/FileFinderModal.tsx`, `fuzzy.ts`, `.module.css`, & `src/ui/navigation/index.ts`:**
  - Centered keyboard-driven fuzzy file picker accepting `tree: SnapshotTreeState`, `onSelectFile`, `onClose`.
  - Calls `tree.load()` on open if `tree.files === null && !tree.isLoading`; displays loading indicator or error + **Retry**.
  - Fuzzy-filters file paths, supports `ArrowUp`/`ArrowDown` navigation, `Enter` or click to open file, `Escape` or backdrop click to dismiss.
- **Wire into `WorkspaceShell`:** Mount `<WorkspaceSidebar />` in the left column and conditionally mount `<FileFinderModal />` when opened from `ReviewHeader` (and `Ctrl/Cmd+P` once M15 lands, or wire `Ctrl/Cmd+P` locally if convenient).

**Tests & Verification:**
- Add `src/ui/navigation/WorkspaceSidebar.test.tsx` and `src/ui/navigation/FileFinderModal.test.tsx` (including lazy load, per-snapshot caching, error/retry, fuzzy ranking, and keyboard selection).
- Run `npm run verify`.

---

### M10: Navigation — Right-Hand Threads Triage Drawer (`ThreadDirectory`)

**Goal:** Build the collapsible right-hand Threads drawer for filtering, sorting, and jumping to any Thread in the Review.

**Changes:**
- **`src/ui/navigation/ThreadDirectory.tsx` & `.module.css` (exported via `src/ui/navigation/index.ts`):**
  - Accepts `threads`, `focusedThreadId`, `onSelectThread`, `onClose`.
  - Filter controls:
    - Status: `All` / `Open` / `Resolved`
    - Waiting on: `All` / `Reviewer` / `Author`
    - Outdated-only toggle
  - Sort toggle: Latest activity (default, by newest Comment timestamp) vs. Thread `#id`.
  - Each row shows `#id`, Open/Resolved status, Outdated badge, `Waiting on` badge, location (`Workspace` or `curPath:curStart[-curEnd]`), and a one-line preview of the latest Comment, highlighting `focusedThreadId`.
  - Clicking a Thread calls `onSelectThread(thread.id)`.
- **Wire into `WorkspaceShell`:**
  - Add `selectThread(threadId)` in `useReviewSession`: resolves the Thread's destination (`workspace` vs `file` at `curPath`), switches `activeView`, and increments `focus = { threadId, seq: prev + 1 }`.
  - Conditionally render `<ThreadDirectory />` in the right drawer slot when `isThreadDrawerOpen` is `true`.

**Tests & Verification:**
- Add `src/ui/navigation/ThreadDirectory.test.tsx` testing all filter combinations, sorting modes, empty states, focused highlight, and click-to-jump.
- Run `npm run verify`.

---

### M11: Conversation Leaves (`src/ui/threads/`: `ThreadCard` & `NewThreadComposer`)

**Goal:** Build the shared, self-contained conversation components used by both `WorkspaceOverview` and `FileReviewPane`, consuming `ReviewMutationContext` for all per-Thread API calls.

**Changes:**
- **`src/ui/threads/types.ts`:** Define `NewThreadTarget` (`{ kind: "workspace" } | { kind: "line", path, side, start, end }`).
- **`src/ui/threads/ThreadCard.tsx` & `.module.css`:**
  - Accepts `thread: ThreadDto`, `isFocused?: boolean`.
  - Consumes `useReviewMutation()` (`applyReviewState`).
  - Renders Thread metadata header (`#id`, line-range & side badge for Line Threads, Open/Resolved pill, `Waiting on` indicator, resolver role/label + timestamp, and Outdated badge + original anchored code excerpt).
  - Renders Comments safely via `src/ui/markdown/` (`<Markdown>`).
  - Supports inline **Edit** (`PATCH /ui/comments/:id`) and **Delete** (`DELETE /ui/comments/:id`) on Reviewer Draft Comments.
  - Supports reply composer (**Add Draft** via `POST /ui/threads/:id/comments`, plus single-request atomic **Comment & resolve** / **Comment & reopen** passing `pendingStatus`).
  - Supports standalone **Resolve** / **Reopen** buttons (`PUT /ui/threads/:id/pending-status`) and `"Will resolve/reopen on Submit"` badge with **Undo** (`DELETE /ui/threads/:id/pending-status`).
  - Owns local in-flight saving state and inline error banners.
- **`src/ui/threads/NewThreadComposer.tsx` & `.module.css`:**
  - Accepts `target: NewThreadTarget`, `onClose: () => void`.
  - Consumes `useReviewMutation()` (`snapshotRef`, `applyReviewState`).
  - Shows target header (`Workspace` or `work L12–L16` / `base L5`), Markdown textarea, Save (`Ctrl/Cmd+Enter`) and Cancel (`Escape`).
  - Submits `POST /api/v1/ui/threads` (sending `{ kind: "workspace", base, body }` or `{ kind: "line", base, snapshot, path, side, start, end, body }`), calls `applyReviewState(next)`, and closes.
- Export `ThreadCard`, `NewThreadComposer`, `NewThreadTarget`, and `ReviewMutationContext` from `src/ui/threads/index.ts`.

**Tests & Verification:**
- Add `src/ui/threads/ThreadCard.test.tsx` and `src/ui/threads/NewThreadComposer.test.tsx` covering every mutation, atomic `Comment & resolve/reopen`, error handling, Draft edit/delete, and Outdated excerpt rendering.
- Run `npm run verify`.

---

### M12: Center Stage — Workspace View (`src/ui/workspace/WorkspaceOverview`)

**Goal:** Complete the **Workspace** center-stage view so the entire Workspace Thread workflow works end-to-end in the browser, and restore the Vite Shiki lazy-chunk assertion.

**Changes:**
- **`src/ui/workspace/WorkspaceOverview.tsx`, `.module.css`, & `index.ts`:**
  - Accepts `threads: readonly WorkspaceThreadDto[]`, `focus: ThreadFocus | null`.
  - Displays a **New Workspace Thread** button toggling an inline `<NewThreadComposer target={{ kind: "workspace" }} />`.
  - Renders each Workspace Thread via `<ThreadCard thread={t} isFocused={focus?.threadId === t.id} />`, or a concise empty state when none exist.
  - Auto-scrolls the targeted `ThreadCard` into view whenever `focus` updates (keyed on `focus.seq`).
- **Wire into `WorkspaceShell`:** Render `<WorkspaceOverview />` in the center stage when `activeView.kind === "workspace"`.
- **Restore bundle check:** Restore `expect(jsFiles.length).toBeGreaterThan(1)` in `tests/integration/ui-bundle.test.ts` (now that `WorkspaceOverview` → `ThreadCard` → `Markdown` → `highlight` is included in the production bundle).

**Tests & Verification:**
- Add `src/ui/workspace/WorkspaceOverview.test.tsx` (creating a Workspace Thread, empty state, focus highlight & scroll trigger).
- Run `npm run verify`.

---

### M13: Center Stage — `FileReviewPane` Pure Row Builder (`src/ui/file-review/diff-rows.ts`)

**Goal:** Implement and thoroughly unit-test the pure TypeScript display-row builder (zero React) that maps diff hunks, file line counts, expanded gaps, Unified/Split mode, full-file mode, Line Threads, and active line selections into a flat virtualizable row list.

**Changes:**
- **`src/ui/file-review/diff-rows.ts`:**
  - Pure types for flat display rows: hunk header row, unified diff line row, split diff line row, `"Expand N lines"` gap row, inline `ThreadCard` row, inline `NewThreadComposer` row.
  - Builds rows for both **Unified** and **Split** diff modes, plus full-file rows for unchanged files.
  - Computes exact top, between-hunk, and bottom gap sizes from `oldLineCount` / `newLineCount` and splices expanded gap lines cleanly when gaps are expanded.
  - Implements the 3-case **spatial Thread placement** algorithm ([simplifications.md §3](./simplifications.md#filereviewpane)):
    1. Target `curEnd` is visible in a loaded hunk or expanded gap → place directly below `curEnd` (including `Outdated` Threads whose last-known `curEnd` falls there).
    2. Target `curEnd` falls inside an unexpanded gap → place directly below that gap's `"Expand N lines"` row (moving under exact `curEnd` once expanded).
    3. Target `curEnd > fileLength` (including `0` for deleted/emptied files) → place at the bottom of the file.
  - Inserts the active `NewThreadComposer` row directly below the selected range's `end` line.
  - Exposes helper lookup functions for hunk row indices (`j`/`k`/`c` navigation) and Thread row indices (auto-scrolling to `ThreadFocus`).

**Tests & Verification:**
- Add exhaustive unit tests in `src/ui/file-review/diff-rows.test.ts` covering:
  - Unified & Split row alignment (paired del/add, pure adds, pure dels, context lines, no-newline markers).
  - Top, middle, and bottom unexpanded gaps + expanded gap splicing.
  - All 3 spatial Thread placement cases (visible line, unexpanded gap, past-EOF / deleted file), both `base` and `work` sides, multiple Threads on the same line, and Outdated Threads.
  - Full-file unchanged mode and inline composer placement.
- Run `npm run verify`.

---

### M14: Center Stage — `FileReviewPane` Loader, Virtualized Viewport, & Inline Threads

**Goal:** Complete the single-file diff and full-file code viewer with on-demand fetches, per-snapshot caching, Shiki syntax highlighting, TanStack Virtual scrolling, line-range selection, and inline Line Threads.

**Changes:**
- **`src/ui/file-review/useFileContent.ts`:**
  - On-demand fetching of:
    - Collapsed diffs (`GET /api/v1/ui/diff/file?snapshot&path` on **Load anyway**).
    - Full-file text (`GET /api/v1/ui/file?snapshot&path&side`, with `force=1` support for oversized unchanged files, using `file.diff.oldPath ?? file.path` when reading `side === "base"` for renamed files).
  - Per-snapshot in-memory cache of fetched unchanged-file text and **"Load anyway"** diffs across file switches; clears automatically when `snapshotRef.snapshot` changes on **Reload**.
  - Runs async Shiki syntax highlighting (`src/ui/highlight/`) for loaded lines with cancellation on file/snapshot switch.
- **`src/ui/file-review/DiffViewport.tsx` & `.module.css`:**
  - Renders the flat row list from `diff-rows.ts` using `@tanstack/react-virtual` (`useVirtualizer` with dynamic `measureElement` for variable-height inline `ThreadCard`s and `NewThreadComposer`s).
  - Supports click and Shift-click line-number selection on both `"base"` and `"work"` sides to open `<NewThreadComposer target={{ kind: "line", ... }} />`.
  - Handles clickable `"Expand N lines"` gap expanders.
  - Auto-scrolls to `focus.threadId` once rows are ready (keyed on `focus.seq`).
  - Implements file-local shortcuts: `j`/`k` (step between diff hunks with active hunk highlight) and `c` (open Line Thread composer on the active hunk).
- **`src/ui/file-review/FileReviewPane.tsx`, `.module.css`, & `index.ts`:**
  - Thin outer component accepting `file: FileReviewTarget`, `snapshotRef: SnapshotRef`, `threads: readonly LineThreadDto[]`, `focus: ThreadFocus | null`.
  - Renders file header (path, rename `oldPath → path`, status badge, **Unified** / **Split** toggle persisted across file switches).
  - Handles all 4 file states cleanly:
    1. **Normal changed file:** renders `DiffViewport`.
    2. **Collapsed changed file (large / generated / lockfile):** shows collapse reason, Thread/Comment count (without mounting cards while collapsed), and **Load anyway** button.
    3. **Binary or submodule change:** shows non-text summary + Thread/Comment count (collapsed by default, with **Show threads** toggle when Threads exist).
    4. **Unchanged file (`file.diff === null`):** loads full text on demand (with oversized confirmation + **Load anyway** for `too-large`, and binary/missing notice if applicable) and renders `DiffViewport` in full-file mode.
  - Resets transient line selection, open composer, and expanded gaps on file switch while preserving Unified/Split mode and per-snapshot content cache.
- **Wire into `WorkspaceShell`:** Render `<FileReviewPane />` in the center stage when `activeView.kind === "file"`.

**Tests & Verification:**
- Add `src/ui/file-review/useFileContent.test.ts` (caching across file switches, cache clear on Reload, renamed Base-side reads) and `src/ui/file-review/FileReviewPane.test.tsx` (all 4 file states, Unified/Split toggle, line/range click selection, inline Thread rendering, context expansion, collapsed/binary toggles, `j`/`k`/`c` navigation).
- Run `npm run verify`.

---

### M15: Global Keyboard Shortcuts & Shortcuts Help Dialog (`src/ui/shell/`)

**Goal:** Wire all global keyboard shortcuts and the `?` help overlay across the complete workspace.

**Changes:**
- **`src/ui/shell/useGlobalShortcuts.ts`:**
  - Registers global `keydown` handler automatically paused while focus is in an `<input>`, `<textarea>`, `<select>`, or `contentEditable`, while any modal (`FileFinderModal`, `CompleteReviewDialog`, `KeyboardShortcutsDialog`) is open, or on a blocking screen.
  - Implements:
    - `[` / `]` — previous/next changed or commented file
    - `n` / `p` — next/previous Thread across Workspace and files (updates `activeView` + `ThreadFocus`)
    - `r` — toggle drafted resolve on the currently focused Open Thread (`PUT`/`DELETE /ui/threads/:id/pending-status` → `applyReviewState`)
    - `s` — **Submit** all Drafts (`sessionActions.submit()`)
    - `Shift+R` — **Reload** from disk (`sessionActions.reload()`)
    - `Ctrl/Cmd+P` — toggle `FileFinderModal` (suppressed when `warnings.untrackedOverflow`)
    - `?` — toggle `KeyboardShortcutsDialog`
- **`src/ui/shell/KeyboardShortcutsDialog.tsx` & `.module.css`:**
  - Accessible modal listing all global and file-local (`j`/`k`, `c`) shortcuts; closes on `Escape`, `?`, or backdrop click.
- **Wire into `WorkspaceShell`:** Connect `useGlobalShortcuts` and `KeyboardShortcutsDialog` (and `ReviewHeader`'s **?** button).

**Tests & Verification:**
- Add `src/ui/shell/KeyboardShortcuts.test.tsx` testing every shortcut, input/modal suppression, `untrackedOverflow` suppression of `Ctrl/Cmd+P`, and `r` resolve toggle.
- Run `npm run verify`.

---

## Phase 3 — End-to-End Verification & Spec Alignment

### M16: Playwright E2E Suite, Domain Spec Updates, & Final Verification

**Goal:** Verify the entire clean-slate stack end-to-end in a real browser against the packed CLI/server binary and update all repository specs to match the new architecture.

**Changes:**
- **Playwright E2E (`tests/e2e/review-flow.test.ts`):** Write focused end-to-end tests covering:
  1. **Turn-based review & manual Reload loop:** Open tokenized URL → defaults to **Workspace** → open changed file → create Line Thread + Workspace Thread → **Submit** → `lcr agent pending` shows pinned Base SHA, snapshot timestamp, and excerpt → edit file on disk (shifting lines) & run `lcr agent comment` + `lcr agent resolve --as claude-code` → verify browser stays frozen until clicking **Reload** → click **Reload** → verify new diff lines, relocated Thread line numbers, Agent reply/resolver metadata, and `(<count>) lcr` tab title.
  2. **Atomic Comment & resolve + Complete Review confirmation:** Draft **Comment & resolve** on an Open Thread, test **Complete Review** Open-Threads confirmation dialog, confirm completion, verify reload against `HEAD` and return to **Workspace**.
  3. **Quick Open & unchanged file commenting:** Open Quick Open (`Ctrl/Cmd+P`), select an unchanged file, comment on a line, verify it appears under the sidebar **Commented** group.
  4. **Missing-Base blocking recovery:** Rewrite/prune the pinned Base commit (`git gc --prune=now`) → **Reload** shows blocking missing-Base recovery screen and `lcr agent pending` fails with `base-missing` → click **End Review and reload from HEAD** → workspace recovers cleanly.
- **Domain specs (per `AGENTS.md` and [simplifications.md](./simplifications.md)):**
  - Update [docs/specs/PRD.md](../specs/PRD.md) (§1, §6.7, D6, S4, U1, U4, DS5, §11).
  - Update [docs/specs/DESIGN.md](../specs/DESIGN.md) (§2, §3, §5.1–§5.3, §5.5, §5.6, §7).
  - Update [docs/specs/API.md](../specs/API.md) (remove `GET /ui/events`, `GET /ui/state`, `GET /ui/diff`; specify `GET /ui/snapshot`, updated `POST /ui/threads`, atomic `pendingStatus` on `POST /ui/threads/:id/comments`, uniform `ReviewerStateResponse`, and snapshot metadata + `409 base-missing` on `/agent/*`).
  - Review [GLOSSARY.md](../../GLOSSARY.md) and [skill/SKILL.md](../../skill/SKILL.md) for any terminology or workflow updates (snapshot timestamp, `base-missing` instruction).
- **Plan cleanup:** Mark milestones done / remove completed plan files per `AGENTS.md`.

**Tests & Verification:**
- Run full `npm run verify` (`typecheck`, `lint`, `boundaries`, `test`, `build`, `e2e`) and confirm every check passes cleanly.
