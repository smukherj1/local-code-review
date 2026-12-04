# MVP Implementation Plan

Builds the MVP described in [PRD.md](../specs/PRD.md) and [DESIGN.md](../specs/DESIGN.md). Requirement ids (D1, T4, …) and constraint ids (C1–C9) refer to those documents.

The plan starts with build and packaging (M0) and the pure review rules (M1–M2). M3–M8 then build one thin slice through every component: start the server → see the diff → open a Thread → Submit → `lcr agent pending` → the agent replies → the reply appears live. M9–M16 each widen that slice by one feature. M17 brings the spec docs in line with what was built.

Mark each sub-milestone's status line `[x]` when it is done. Delete this file once M17 is done.

## Decisions made while planning

These change the current specs. M17 writes them back into the spec docs.

- **Snapshot tree per sync.** A sync runs `git add -A` into the scratch index, then `git write-tree`, then `git diff -M <base> <snapshot>`. Blobs land in `<data>/objects` (ADR 0005). Every later read of the loaded diff (file text, expanded context, "Load anyway", the tree) names the snapshot id, so it always matches the diff on screen (D6). Anchors relocate against the same tree. `<data>/objects` is deleted when the server starts. No snapshot id is stored in SQLite.
- **The Reviewer's resolve and reopen are Drafts.** A Thread holds at most one pending status change (`resolve` or `reopen`) from the Reviewer. Only the Reviewer can see it, and it applies on Submit. It is allowed only on a Thread that has been Submitted. At Submit, a change whose target state already holds is skipped, and the original resolver and time are kept (ST4).
- **The Author can reopen.** `lcr agent resolve` and `lcr agent reopen` take effect immediately.
- **Waiting on.** An Open Thread waits on the other role from whoever wrote its latest submitted Comment. Resolve and reopen never count. A Reviewer's submitted Comment on a Resolved Thread reopens it (ST3). An Author's Comment on a Resolved Thread leaves it Resolved.
- **`lcr server start`** always prints the URL with the token to stderr. It gains a `--no-open-browser` flag.
- **Tests.**
  - Services are tested against real `node:sqlite` and real git temp repos, with fakes only to inject failures.
  - HTTP is tested in-process through Hono's `app.request()`. A real socket is used only where the CLI or process management is involved.
  - UI logic has component tests (Vitest, @testing-library/react, happy-dom).
  - E2E tests (Playwright and the CLI) cover only the happy path, and run against the packed tarball installed under Node 24.
- **Tooling.**
  - Biome for lint and format.
  - dependency-cruiser enforces the import boundaries in DESIGN §4.
  - CSS Modules for UI styles. Shiki tokens map to CSS classes.
  - CI is one GitHub Actions job on Node 24 and `ubuntu-latest`.
- **Out of scope:** `npm publish` and choosing the npm name. The skill-install paths ship as provisional. Checking them, the PRD §12 acceptance run and a macOS run are a manual checklist in M17.

### Assumptions (flag if wrong)

- An Author's `resolve` on a Thread that is already Resolved, or `reopen` on one that is already Open, succeeds and changes nothing (`changed: false`). If it carries `-m`, the Comment is still posted.
- Completing a Review keeps any unsubmitted Drafts in the Completed Review as Drafts. The confirmation dialog shows how many there are.

## Conventions used below

- **Test tags:** `[unit]`, `[integration]` or `[e2e]`. Every integration test that touches git also asserts that the repo's index, refs and `.git/objects` are byte-for-byte unchanged (C1), using the shared `assertRepoUntouched` helper.
- **Test locations:** unit tests sit next to their source as `*.test.ts(x)`. Integration tests go in `tests/integration/`, and e2e tests in `tests/e2e/`.
- **Routes** are relative to `/api/v1/`. Request and response bodies are Zod schemas in `src/shared`. Errors use one shape: `{ error: { code: ErrorCode, message } }`. `ErrorCode` is a closed enum that grows milestone by milestone.

---

## M0: Scaffold, build, packaging and CI

- [ ] Status

**APIs**
- `package.json`:
  - `"bin": {"lcr": "dist/lcr.js"}`, `"files": ["dist"]`, `"engines": {"node": ">=24"}`, `"type": "module"`, no `dependencies` (C4), `"private": true` until the name is chosen.
  - Scripts: `build` (`bun build src/main.ts --target=node --format=esm` and `vite build`), `typecheck`, `lint` (Biome), `boundaries` (dependency-cruiser), `test` (Vitest), `e2e`.
- `src/main.ts` adds the node shebang. Bare `lcr` and `lcr --help` print help that mentions `lcr server start` (W8). `lcr --version` prints the package version.
- `.dependency-cruiser.cjs` encodes the import table in DESIGN §4, including "no `node:*` in `server/review`".
- `src/ui` has its own `tsconfig.json` (DOM types). Vite's `root` is `src/ui` and its output goes to `dist/ui/`.
- `.github/workflows/ci.yml` runs typecheck, lint, boundaries, test, build and e2e on Node 24, `ubuntu-latest`.
- Test helper `tests/helpers/package.ts`: `installPackedLcr()` runs `npm pack` and installs the tarball into a temp prefix. It returns the path of the `lcr` binary.

**Tests**
- [e2e] Install the packed tarball. Running `lcr` with no arguments exits 0 and prints help that contains `lcr server start`.
- [e2e] Inspect the packed tarball. It contains only `dist/` and `package.json`. Its `package.json` has no `dependencies` and no install scripts, and the tarball has no `*.node` files (C3, C4).
- [integration] Run dependency-cruiser on a fixture where `src/server/review` imports `node:fs`, and one where `src/cli` imports `src/server/storage`. Both runs fail and name the broken rule.

## M1: Review rules — Threads, Drafts, Submission, status, waiting-on, to-do, lifecycle

- [ ] Status

**APIs** (`src/server/review`: pure, and imports only `shared` types)
- `shared`:
  - `Role` (`reviewer | author`), `ThreadStatus` (`open | resolved`), `PendingStatusChange` (`resolve | reopen`).
  - `TodoEmptyReason`: `no-active-review | nothing-submitted | all-resolved | all-waiting-on-reviewer`.
- `waiting-on.ts`:
  - `waitingOn(thread): Role | null` returns `null` for Resolved Threads and for Threads with no submitted Comment. Otherwise it returns the opposite of the role that wrote the latest submitted Comment.
- `todo.ts`:
  - `authorTodo(review | null): { kind: "items", threadIds } | { kind: "empty", reason: TodoEmptyReason }` (P1, P2, R5).
  - `reviewerWaitingCount(review): number` gives the U4 count.
- `threads.ts`:
  - `planSubmission(review, now): SubmissionPlan` covers S3, ST3 and pending changes. The plan contains: Drafts to mark submitted; status changes to apply; status changes skipped because the target state already holds; and Threads reopened because a Reviewer Comment landed on a Resolved Thread. If a Thread has both a reply and a pending `resolve`, the resolve wins.
  - `checkPendingStatus(thread, change): Ok | InvalidState` rejects never-submitted Threads and a change to the state the Thread is already in.
  - `planAuthorStatus(thread, change): { changed: boolean }` decides whether an Author's resolve or reopen changes anything.
- `lifecycle.ts`:
  - `planDraftDeletion(review, commentId): "delete-comment" | "delete-thread" | "discard-review"` (R2). It returns `"discard-review"` only if the Review has never been Submitted and this is the last Draft Thread's first Comment.
  - `planCompletion(review): { openThreadIds, draftCount }` (R3).

**Tests**
- [unit] `waitingOn`:
  - An Author's latest submitted Comment means the Thread waits on the Reviewer, and a Reviewer's means it waits on the Author.
  - A later Draft reply changes nothing (ST5).
  - A Reviewer reopen with no Comment, after the Author's Comment, waits on the Reviewer.
  - A Resolved Thread returns `null`.
- [unit] `authorTodo` gives each of the four empty reasons for a matching Review. With a mix of Threads, it lists only the Open Threads waiting on the Author.
- [unit] `planSubmission`:
  - Drafts become submitted.
  - A pending resolve on an Open Thread resolves it, recording the Reviewer and the submit time.
  - A pending resolve on a Thread the Author has already resolved is skipped, and the Author is kept as the resolver.
  - A Reviewer Comment on a Resolved Thread reopens it.
  - A reply and a pending resolve on the same Thread: the Thread ends up Resolved, with the reply as its closing Comment.
- [unit] `checkPendingStatus` rejects a pending change on a never-submitted Thread, and a `resolve` on a Resolved Thread.
- [unit] `planDraftDeletion`:
  - Deleting a Draft reply returns `delete-comment`.
  - Deleting the first Comment of a never-submitted Thread, when other Draft Threads remain, returns `delete-thread`.
  - Deleting the last Draft Thread of a never-submitted Review returns `discard-review`.
  - The same deletion after a Submission returns `delete-thread`.
- [unit] `planCompletion` lists the Open Threads and counts the Drafts.

## M2: Anchor relocation rules

- [ ] Status

**APIs** (`src/server/review/anchors.ts`)
- `relocateAnchors(anchors: Anchor[], source: AnchorSource): Relocation[]` (T3–T5).
  - `AnchorSource` is plain data: `{ renames: Map<basePath, currentPath>, files: Map<path, string | null>, baseAvailable: boolean }`.
  - Each `Relocation` is `{ threadId, curPath, curStart, curEnd, outdated }`.
  - Base-side anchors never move, unless `baseAvailable` is false; then they become Outdated.
  - Working-tree anchors follow `base_path` through `renames` (falling back to `path`). Then the rule searches for an exact match of the snapshot. If there are several matches, it prefers a matching context, then the match nearest the last known position. If none matches, it keeps the last position and sets `outdated`. CRLF is ignored for matching.
- `shared`: `Side` (`base | work`), `Anchor`.
- Constant `ANCHOR_CONTEXT_LINES = 3` sets the number of context lines captured on each side of the anchored lines (T3).

**Tests**
- [unit] An unchanged file leaves the position the same. Lines inserted above the anchor shift it down by the right number of lines.
- [unit] When the snapshot appears twice, the match whose context also matches wins. When the context matches both, the match nearest the last position wins.
- [unit] A snapshot that has been removed gives `outdated` and keeps the last position. Restoring the lines later clears `outdated`.
- [unit] Renames:
  - A single rename (`a → b`) carries the Thread to `b`.
  - A chained rename (`a → b → c`, which git reports as `a → c`) carries it to `c`.
  - A renamed brand-new file with a null `base_path` becomes Outdated.
- [unit] A change that only converts the line endings to CRLF still matches.
- [unit] Base-side anchors are unchanged. With `baseAvailable: false`, they are Outdated.

## M3: Store

- [ ] Status

**APIs** (`src/server/storage`)
- `openStore(dataDir): Promise<Store>`:
  - Creates `dataDir` with mode `0700`.
  - Patches `process.emitWarning` to drop the `node:sqlite` ExperimentalWarning, then loads `node:sqlite` with `await import`.
  - Opens `<dataDir>/lcr.db` with `journal_mode=WAL`, `synchronous=FULL` and `busy_timeout`, and applies the migrations.
  - Throws `StoreError{code: "db-too-new"}` with the message "upgrade lcr" when `user_version` is newer than the migrations it knows.
- `Store.transaction(fn: (tx) => T): T` is the only way to write. `tx` exposes typed reads and writes for:
  - reviews, threads (including `pending_status`), comments and submissions;
  - `nextThreadId()`, a Workspace-wide sequence that is never reused;
  - `setPositions(relocations)`.
- `Store.close()`.
- Migration 1 creates the schema in DESIGN §5.4, plus `threads.pending_status`. `comments.submission_id` is null for Author Comments.

**Tests**
- [integration] Open a new data directory. The directory has mode `0700` and the schema is at the latest version. Opening it again is a no-op.
- [integration] Set `user_version` above the latest migration, then open the database. `openStore` rejects with `db-too-new`.
- [integration] Write inside `transaction`, then throw. After the rollback no rows are visible.
- [integration] Close and reopen the database. Committed reviews, threads and comments are all still there (durability).
- [integration] Thread ids across two Reviews, where the first was completed: the ids keep increasing and none is reused.
- [integration] Spawn Node with a script that calls `openStore`. Its stderr has no `ExperimentalWarning`.

## M4: Vcs — Workspace, Base and snapshot diff (basic)

- [ ] Status

**APIs** (`src/server/io/vcs`)
- `resolveWorkspace(cwd): Promise<Workspace>`:
  - Runs `git rev-parse --show-toplevel` and `realpath`. It also records the git dir, the common dir, the index path and the repo's objects dir.
  - Checks `git --version` ≥ 2.30, once per process.
  - Errors: `VcsError{code: "not-a-repo" | "git-too-old" | "git-missing"}` (W7, C9).
- `workspaceDataDir(workspace, env): string` returns `$XDG_DATA_HOME` (or the platform default) + `lcr/workspaces/<first 16 hex chars of sha256(path)>` (DS1).
- `createGitVcs(workspace, dataDir): Promise<Vcs>` deletes `<dataDir>/objects` and creates a new, empty one. The `Vcs` port has these methods. Every git call sets `GIT_OPTIONAL_LOCKS=0`, the private index and the private object dir (C1, ADR 0005).
  - `currentBase(): Promise<Sha>` returns `HEAD`, or the empty tree in a repo with no commits.
  - `sync(base): Promise<DiffSnapshot>` copies the real index to `scratch-index`, then runs `git add -A`, `git write-tree` and `git diff -M -z <base> <snapshot>`. It returns `{ base, snapshot, files: FileDiff[], renames }`.
  - `readFile(treeish, path): Promise<FileContent>`, where `FileContent` is `{ kind: "text", text } | { kind: "binary" } | { kind: "missing" }`.
  - `listFiles(snapshot): Promise<string[]>`.
- `shared`: `FileDiff` is `{ path, oldPath?, status: added | deleted | modified | renamed, hunks: Hunk[] }`. Each `Hunk` holds `lines: { kind: context | add | del, oldNo?, newNo?, text }[]`.
- Test helper `tests/helpers/git-repo.ts` provides `makeRepo({ files, commits })` and `assertRepoUntouched(repo, fn)`.

**Tests**
- [integration] A repo with one staged, one unstaged and one untracked change, plus one ignored file. `sync` lists the three changes and leaves out the ignored file (D1).
- [integration] A repo with no commits. `currentBase` is the empty tree's id, and `sync` shows every file as added.
- [integration] Call `sync`, edit a file on disk, then call `readFile(snapshot, path)`. It returns the content from the time of the sync (D6).
- [integration] Run `createGitVcs` on a data dir that holds leftover objects from an earlier run. The objects are gone.
- [integration] Run from a subdirectory of the repo: `resolveWorkspace` returns the top level, resolved through symlinks. Run from outside any repo: it fails with `not-a-repo`. With a fake `git` on `PATH` that reports 2.29: it fails with `git-too-old`.
- [unit] The diff parser handles quoted paths, paths with spaces or non-ASCII characters, `\ No newline at end of file`, and an empty hunk list for a mode-only change.

## M5: Server process, HTTP skeleton and security

- [ ] Status

**APIs**
- `src/server/main.ts`:
  - `startServer({ cwd, openBrowser, log }): Promise<RunningServer>`.
    - Resolves the Workspace and takes the `O_EXCL` start lock. A stale lock or descriptor whose health check fails is taken over.
    - Binds `127.0.0.1:0` (SEC1, W4). Writes `server.json` and `workspace.json` atomically with mode `0600` (DS3, DS4).
    - Prints the URL with the token to stderr, and opens it unless `openBrowser` is false.
    - If a healthy server is already running, it opens the browser to it and returns `{ alreadyRunning: true }` (W3).
    - On SIGINT/SIGTERM or `control/shutdown`, it deletes `server.json` and sets `lastStoppedAt`.
  - `findRunningServer(cwd): Promise<ServerHandle>` reads `server.json` and checks `GET health` against the token and the Workspace.
    - Errors: `no-server` ("run \"lcr server start\" in this Workspace", W6) and `version-mismatch` ("restart the server with `lcr server stop` then `lcr server start`").
- `src/server/process`: descriptor read and write, the start lock, and the liveness check (internal to `server/main.ts`).
- `src/server/http`: `createApp({ token, port, services, uiDir }): Hono`.
  - The Host must be `127.0.0.1:<port>` or `localhost:<port>`.
  - `ui/*` non-GET requests need `Origin == http://<Host>`. A request to `agent/*` or `control/*` that carries any `Origin` is rejected. No CORS headers are ever sent (SEC3).
  - `GET /?t=<token>` sets the cookie `lcr_<port>` (`HttpOnly; SameSite=Strict; Path=/`) and answers `303 /` (SEC2).
  - Static `dist/ui/` is served with the CSP `default-src 'self'; connect-src 'self'`.
  - Routes: `GET health` returns `{ workspace, version, pid }`. `POST control/shutdown`.
  - Logs are JSON lines on stderr.
- `src/cli`:
  - `runCli(argv, deps): Promise<number>`, where `deps = { startServer, findRunningServer, stdout, stderr, stdin, env }`.
  - `lcr server start [--no-open-browser]` and `lcr server stop`. `stop` calls `control/shutdown` and skips the version check.

**Tests**
- [integration] Security, via `app.request()`:
  - A wrong `Host` gets 403.
  - A `ui/*` POST with a foreign `Origin`, or with no `Origin`, gets 403.
  - An `agent/*` request carrying an `Origin` gets 403.
  - A missing or wrong cookie or bearer token gets 401.
  - No response carries an `Access-Control-*` header.
- [integration] Handshake: `GET /?t=<good>` gives a 303 to `/` with the port-named cookie flagged `HttpOnly; SameSite=Strict`. `GET /?t=<bad>` gives 401 and sets no cookie.
- [integration] Static UI responses carry the strict CSP header.
- [integration] Real socket:
  - `lcr server start --no-open-browser` in a temp repo writes `server.json` with mode `0600`, and prints a URL with the token.
  - `lcr server stop` exits 0, removes `server.json` and sets `workspace.json.lastStoppedAt`.
- [integration] A second `server start` while one is running reports the running server and exits 0. Two concurrent starts leave exactly one server running.
- [integration] A `server.json` left behind by a dead pid is taken over by the next `server start`.
- [integration] A `server.json` with another version makes `lcr agent pending` exit non-zero with the restart hint.
- [e2e] Run the tarball binary: `lcr server start --no-open-browser`, then `lcr server stop`.

## M6: ReviewService and the Reviewer API (diff, Threads, Drafts, Submit)

- [ ] Status

**APIs**
- `src/server/services`:
  - `createEventBus(): EventBus` with `publish(event)` and `subscribe(fn) → unsubscribe`. `UiEvent` is `disk-changed | review-changed | thread-changed{id} | drafts-changed`.
  - `createReviewService({ store, vcs, bus, now = Date.now, newId = ulid }): { reviewer, author }`.
    - Every mutation runs one Store transaction and publishes only after the commit (C7).
    - Syncs run one at a time behind an in-process mutex.
    - Until M10, a new Thread's `cur_*` copies its original anchor.
- Routes under `ui/*` (cookie auth, acting as the Reviewer):
  - `GET state` returns `{ review | null, threads: Thread[] (with comments, including the Reviewer's Drafts), waitingOnReviewer }`.
  - `GET diff` syncs, then returns `{ base, snapshot, files, positions: Record<threadId, Position> }`.
  - `GET file?snapshot&path&side` returns `FileContent`.
  - `POST threads` takes `{ kind: "workspace", body }` or `{ kind: "line", base, path, basePath?, side, start, end, snapshot, contextBefore, contextAfter, body }`. It returns the Thread. The first Thread starts the Review and pins `base` (R2). A `base` that no longer exists gets 409 `base-missing`.
  - `POST threads/:id/comments {body}` adds a Draft.
  - `PATCH comments/:id {body}` and `DELETE comments/:id` work on Drafts only. A delete can delete the Thread or discard the Review.
  - `POST submit` returns `{ submissionId, submitted, statusChanges: { applied, skipped } }`.
  - `GET events` is the SSE stream from the EventBus.
- `ErrorCode` adds `not-found`, `invalid-state` and `base-missing`.

**Tests**
- [integration] Service, with a real Store and a real git repo:
  - Creating the first Line Thread starts a Review pinned to the `base` sent by the browser.
  - Before Submit, `author.pending()` reports `nothing-submitted`.
  - After Submit, the Thread waits on the Author.
- [integration] Service: delete the only Draft Thread of a never-submitted Review. The Review is discarded, and the next Thread pins the current `HEAD`.
- [integration] Service: create a Thread with a `base` SHA that doesn't exist. It fails with `base-missing`, and no Review is started.
- [integration] Service with a fake Store whose commit throws: the mutation fails and nothing is published on the EventBus.
- [integration] HTTP via `app.request()`:
  - `PATCH` or `DELETE` on a submitted Comment gets 409 `invalid-state`.
  - An unknown Thread id gets 404.
  - A malformed body gets 400 with the Zod issue.
- [integration] SSE over a real socket: a client on `GET ui/events` receives `thread-changed` and `drafts-changed` after a Draft is created, and only after the transaction has committed.
- [integration] Restart: create Drafts, stop the server, start it again. `GET state` returns the same Drafts (S2).

## M7: Author API and `lcr agent` commands

- [ ] Status

**APIs**
- Routes under `agent/*` (bearer auth, acting as the Author; the label comes from the `X-Lcr-Agent` header, 1–64 printable characters, default `agent`):
  - `GET pending` syncs first. It returns `{ kind: "items", threads: AuthorThread[] } | { kind: "empty", reason }`.
  - `GET threads/:id` syncs first and returns an `AuthorThread`.
  - `POST threads/:id/comments {body}`.
  - `POST threads/:id/resolve {body?}` and `POST threads/:id/reopen {body?}` take effect immediately and return `{ thread, changed }`.
  - `AuthorThread` is `{ id, anchor: workspace | { path, side, start, end }, outdated, code: { before, lines, after } | { snapshot }, status, waitingOn, comments }`. It lists submitted Comments only.
  - Never-submitted Threads return 404. Threads from a Completed Review return 410 `thread-in-completed-review`.
- CLI:
  - `lcr agent pending [--json]` and `lcr agent show <id|#id> [--json]`.
  - `lcr agent comment <id> [<markdown> | -]`.
  - `lcr agent resolve <id> [-m <markdown>]` and `lcr agent reopen <id> [-m <markdown>]`.
  - `--as <label>` or `LCR_AGENT`. The help for `resolve` encourages a closing Comment (ST2).
  - `src/cli/format.ts`: `formatPending(response): string` and `formatThread(thread): string`. They produce plain text for an LLM: id, anchor, code with line numbers or the Outdated note with the snapshot, and the Comment history (P2).
- `ErrorCode` adds `thread-in-completed-review`.

**Tests**
- [integration] Real server and CLI as a child process:
  - The Reviewer submits two Threads. `lcr agent pending` prints both, with their anchors, code and Comments.
  - `--json` output validates against the shared schema.
- [integration] `lcr agent pending` prints each empty reason when the Review is set up for it: none active, nothing submitted, all Resolved, all waiting on the Reviewer.
- [integration] `lcr agent comment 12 -` reads the body from stdin. The Thread then waits on the Reviewer and drops out of `pending`. The UI's SSE client receives `thread-changed`.
- [integration] `lcr agent resolve '#12' -m "Renamed in foo.ts:12"` resolves the Thread, records the label from `--as`, and posts the closing Comment. Running it again exits 0 and reports no change.
- [integration] `lcr agent reopen 12` on a Resolved Thread makes it Open. Its waiting-on is unchanged (decided by the latest Comment).
- [integration] `lcr agent comment` on a Resolved Thread leaves it Resolved.
- [integration] `lcr agent show` on a never-submitted Thread exits non-zero with "not found". On a Thread from a Completed Review, it exits non-zero with the completed-Review message.
- [integration] `lcr agent pending` with no server running exits non-zero within 2 s and prints `run "lcr server start" in this Workspace` (W6). It does not start a server.
- [integration] `lcr agent pending` outside a git repo exits non-zero with the not-a-repo message (W7).
- [unit] `formatPending` covers a Workspace Thread, a Line Thread, an Outdated Thread showing its snapshot, Markdown bodies containing fenced code, and each empty reason.

## M8: UI — diff view of one file

- [ ] Status

**APIs** (`src/ui`)
- `api/`: TanStack Query hooks `useReviewState()`, `useDiff()` (refetched only on Reload) and `useFile(snapshot, path, side)`.
- `<App>` holds the file sidebar (changed files) and a `<DiffView file layout="unified">`, which is virtualised with TanStack Virtual and renders one selected file at a time.
- `highlight/`: `highlightFile(text, lang): TokenLine[]` uses Shiki's JS regex engine. Grammars load as lazy chunks. Tokens map to CSS classes, never inline HTML.
- Styles use CSS Modules.

**Tests**
- [unit] `<DiffView>` with a mocked `useDiff`: the line numbers and add/delete/context markers match the hunks. A file with 20k lines renders only the visible rows.
- [unit] `highlightFile` gives tokens with class names, and no `style` attributes or HTML strings.
- [integration] Every file in the built `dist/ui/` is same-origin: no `http(s)://` URL in a `<script>`, `<link>` or `import()` (SEC4).

## M9: UI — Threads, Drafts, Submit and live updates (first end-to-end slice)

- [ ] Status

**APIs** (`src/ui`)
- `<LineGutter>`: click a line, or shift-click to select a range on a single side, to open a `<Composer>`. The composer sends the T3 snapshot and context from the loaded diff.
- `<ThreadCard>`: Comments, Draft edit and delete, and a reply.
- `<WorkspaceThreads>`: a list of Workspace Threads with a "New Workspace Thread" action.
- `<SubmitBar>`: the Draft count and **Submit**.
- `<Markdown>`: react-markdown without `rehype-raw`. Links are limited to `http(s)` and `mailto`, and images are not rendered (C8).
- `events/useUiEvents()`: one `EventSource`. `review-changed`, `thread-changed` and `drafts-changed` call `invalidateQueries`.
- The document title is `(<n>) lcr`, where n is the number of Open Threads waiting on the Reviewer (U4).
- A new Thread renders at the `(path, side, start..end)` that was clicked, until the next Reload.

**Tests**
- [unit] `<Composer>` for a selected range: the request carries `side`, `start`, `end`, the snapshot lines and 3 context lines on each side, all from the loaded diff.
- [unit] A shift-click from a deleted line onto an added line snaps the range to the side where the selection started.
- [unit] `<Markdown>` with a raw `<script>`, an `<img src=http…>` and a `javascript:` link renders none of them as active content.
- [unit] `useUiEvents` with a fake EventSource: `thread-changed` invalidates the Thread's query and `disk-changed` does not.
- [unit] The title shows the count of Open Threads waiting on the Reviewer. A Draft reply leaves it unchanged.
- [unit] After creation, a Thread renders at its original range, even when the server's response has a different `cur_start`.
- [e2e] Playwright against the tarball, in a temp repo with changes:
  1. Open the tokenised URL.
  2. Comment on a line and Submit.
  3. `lcr agent pending` lists the Thread.
  4. `lcr agent comment` posts a reply.
  5. The reply appears in the browser without a reload, and the title count becomes 1.

## M10: Sync and anchor relocation in the service

- [ ] Status

**APIs**
- ReviewService runs `relocateAnchors` inside every sync and writes `cur_*` and `outdated` in the same transaction. A sync runs in `GET ui/diff`, `GET agent/pending`, `GET agent/threads/:id`, and immediately after a Line Thread is created (T4, T5, D6).
- At creation, `basePath` is filled in from the loaded diff's rename map.
- `GET ui/diff` `positions` and `AuthorThread` both carry the relocated positions and `outdated`.
- The UI shows an Outdated badge and the original snapshot on Outdated Threads (T5).

**Tests**
- [integration] The Reviewer submits a Thread on line 10. The agent inserts 5 lines above it. Without a Reload, `lcr agent pending` shows the Thread at line 15 with matching code.
- [integration] The UI loads the diff, then a file is edited on disk, then the Reviewer creates a Thread from the stale diff. The Thread's position is where the clicked lines are now. If those lines were deleted, the Thread is Outdated.
- [integration] An Outdated Thread in `pending` shows its snapshot and the Outdated note. Restoring the lines clears the flag on the next sync.
- [integration] `git mv a.ts b.ts`, then a plain `mv b.ts c.ts` (a rename to an untracked path): the Thread anchored in `a.ts` relocates to `c.ts`.
- [unit] `<ThreadCard>` for an Outdated Thread shows the badge and the snapshot, and keeps the status controls.

## M11: Watcher and the Reload banner

- [ ] Status

**APIs**
- `src/server/io/watch`:
  - `startWatcher({ root, gitDirs, getIgnoredDirs, onChange, intervalMs = 250 }): { close() }`.
  - It uses chokidar v4. Git-ignored directories are skipped, and the list is refreshed when a `.gitignore` changes.
  - In the git dirs it watches only `HEAD`, `index` and `refs/`.
- `Vcs.ignoredDirs(): Promise<string[]>`. `server/main.ts` wires `onChange` to publish `disk-changed`.
- UI `<ReloadBanner>`: `disk-changed` sets a flag. **Reload** clears the flag, then refetches `useDiff`, so an event that arrives during the Reload brings the banner back.

**Tests**
- [integration] Real chokidar on a temp repo:
  - Editing a tracked file calls `onChange` within 1 s.
  - Creating a file under an ignored `node_modules/` doesn't call it.
  - Changing `.git/HEAD` calls it.
- [integration] A burst of 50 writes calls `onChange` at most once per 250 ms.
- [integration] A sync (`GET ui/diff`) does not trigger the Watcher, because nothing in the Workspace or the watched git paths changes.
- [unit] `<ReloadBanner>`: the event shows the banner. Reload hides it and refetches the diff. An event during the refetch shows the banner again.
- [e2e] Playwright: with the page open, edit a file. The banner appears within about 1 s. Clicking Reload shows the new line, and a Thread on lines that moved is shown at its new position.

## M12: Status changes and Complete Review

- [ ] Status

**APIs**
- Routes:
  - `PUT ui/threads/:id/pending-status {change: "resolve" | "reopen"}` and `DELETE ui/threads/:id/pending-status`. Both are Drafts, applied on Submit.
  - `POST ui/review/complete {confirm: boolean}`. If there are Open Threads and `confirm` is false, it answers 409 `open-threads` with `{ openThreadIds, draftCount }` (R3).
- After completion, `GET ui/state` returns `review: null` and the Author's to-do is `no-active-review` (R4, R5).
- UI:
  - `<ThreadCard>` offers Comment, Comment and resolve, Comment and reopen, and resolve or reopen without a Comment. A pending change shows "Will resolve on Submit" with Undo.
  - A reopen with no Comment shows the hint "the Author won't see this until you add a Comment".
  - `<ThreadCard>` shows who resolved the Thread and when (ST4).
  - The Complete Review dialog lists the Open Threads and the Draft count.
- `ErrorCode` adds `open-threads`.

**Tests**
- [integration] Service:
  - A pending resolve is invisible to `pending` until Submit, and resolves the Thread on Submit.
  - When the agent resolves first, Submit reports the change as skipped and keeps the agent as resolver.
- [integration] Service: a pending change on a never-submitted Thread gets 409 `invalid-state`.
- [integration] Complete with Open Threads and no confirmation gets 409 with the Thread list. With `confirm`, the Review is completed. The Completed Review's rows are still in `lcr.db`, and `lcr agent pending` reports `no-active-review`.
- [integration] After completion, the next Thread starts a new Review pinned to the current `HEAD`, and its id continues the sequence.
- [unit] `<ThreadCard>` with a pending change shows the label and Undo. A reopen with no Comment shows the hint.
- [unit] The Complete Review dialog lists the Open Threads and Drafts returned in the 409.
- [e2e] Playwright: the agent resolves Thread #1, and the browser shows it Resolved with the agent's label. The Reviewer drafts a resolve on #2, Submits, then completes the Review. The UI shows that no Review is active.

## M13: Repository states

- [ ] Status

**APIs**
- `DiffSnapshot` gains `conflicts: string[]` (from `git ls-files -u -z`) and `diff: { kind: "ok", files } | { kind: "base-missing" }`. Each sync checks `git cat-file -e <base>^{tree}` (DS5).
- `FileDiff.status` gains `submodule` (with `Subproject a1b2→c3d4`) and `symlink` (shown as a change to the target text).
- UI banners: conflicts (D5) and base missing (DS5). While the Base is missing, Threads, Comments and Submit still work.

**Tests**
- [integration] A SHA-256 repo: `sync` and an empty-repo Base both work.
- [integration] A linked worktree is its own Workspace with its own data dir. The diff uses the worktree's index.
- [integration] Mid-merge with a conflict: `conflicts` lists the file, and the conflict markers appear as content.
- [integration] Pruned Base: commit, start a Review, `git reset --hard HEAD~`, then expire the reflog and `git gc --prune=now`.
  - `GET ui/diff` returns `base-missing`.
  - Base-side Threads become Outdated with their snapshot in `pending`. Working-tree Threads still relocate.
  - Submit still succeeds.
- [integration] A submodule pointer change is listed as a submodule change, and lcr doesn't descend into it.
- [integration] A changed symlink shows a change to its target text.
- [integration] Detached HEAD and mid-rebase states: `sync` succeeds with no special handling.
- [unit] The conflict and base-missing banners render from their diff states, and the Thread controls stay enabled.

## M14: Reviewability limits

- [ ] Status

**APIs**
- `FileDiff` gains `reviewable: { kind: "ok" } | { kind: "binary" } | { kind: "collapsed", reason: "large" | "generated" | "lockfile" }`. Collapsed files have no hunks.
- Constants: `MAX_FILE_BYTES = 1 MiB`, `MAX_FILE_LINES = 20_000`, `MAX_UNTRACKED = 5_000`. The built-in lockfile and generated-file pattern list (D4) is also a constant.
- `DiffSnapshot.untrackedOverflow: boolean`. When it is true, the sync stops before `git add -A` and the UI shows the "did you forget a `.gitignore`?" banner.
- `GET ui/diff/file?snapshot&path` returns the hunks for one collapsed file ("Load anyway"). `GET ui/file` gains `force=1` for large files.

**Tests**
- [integration] Files git's numstat reports as binary, and files with invalid UTF-8, are both `binary` ("changed, not reviewable").
- [integration] A 2 MB text file is `collapsed/large`. `GET ui/diff/file` returns its hunks from the snapshot, and a Thread can be created on it.
- [integration] `package-lock.json` and `bun.lock` are `collapsed/lockfile`. A file matching a generated pattern is `collapsed/generated`.
- [integration] 5,001 untracked files: `untrackedOverflow` is true, and `GET ui/diff` returns within a few seconds.
- [unit] A collapsed file renders a **Load anyway** button, and a binary file renders "changed, not reviewable".

## M15: Full-file view, layouts and navigation

- [ ] Status

**APIs**
- `GET ui/tree?snapshot` returns every file in the snapshot: tracked, plus untracked files that aren't ignored. `GET ui/file` serves only paths in that tree. It rejects `..`, absolute paths and unknown paths with 404, and never follows a symlink, because it reads blobs, not files on disk.
- UI:
  - `<DiffView>` gains `layout: "unified" | "split"` and context expansion from `useFile`.
  - Unchanged files open in the same view, with Threads allowed on any line (T2).
  - The sidebar has a "Full tree" toggle and a **Commented** group (U1).
  - `<FuzzyFinder>` covers the tree (U2).

**Tests**
- [integration] `GET ui/file` returns 404 for `../etc/passwd`, an absolute path, an ignored `.env`, and a symlink pointing outside the Workspace (the response for the symlink is its target text, never the target's content).
- [integration] A Thread on an unchanged file relocates when lines are inserted above it, using the same rules as a changed file.
- [unit] Split and unified layouts of the same hunks put the same line numbers on each side. Expanding context fills the gap between hunks from the full file.
- [unit] The sidebar shows an unchanged file with a Line Thread in the Commented group, and the full-tree toggle shows every file in the tree.
- [unit] `<FuzzyFinder>` ranks `src/ui/App.tsx` first for the query `uiapp`.

## M16: Thread panel, keyboard, fenced code, Agent Skill

- [ ] Status

**APIs**
- UI:
  - `<ThreadPanel>` lists every Thread. It filters by status, Outdated and waiting-on, and sorts by latest activity (U3).
  - Keyboard: next/previous file, hunk and Thread; start a Comment; Submit; resolve (U5). A `?` overlay lists the shortcuts.
  - `<Markdown>` highlights fenced code with Shiki (T6).
- `skill/SKILL.md` covers PRD A1 points 1–5. It is imported into the bundle as text and carries a marker comment.
- CLI:
  - `lcr skill print` (A3).
  - `lcr skill install [--project] [--agent <name>]` (A2) uses the table `AGENT_SKILL_DIRS: Record<Agent, { detect, userDir, projectDir }>` for Claude Code, Codex, Antigravity and pi. The paths are provisional (PRD §13.2).
  - It overwrites only files that carry the marker. `--project` writes both `.claude/skills/` and `.agents/skills/`.

**Tests**
- [unit] `<ThreadPanel>`: each filter shows only the matching Threads, and the sort puts the Thread with the newest Comment first.
- [unit] Each keyboard shortcut fires its action. Shortcuts are ignored while typing in a Composer.
- [unit] `<Markdown>` renders a ```` ```ts ```` block with token classes.
- [integration] `lcr skill print` prints exactly the content of `skill/SKILL.md`.
- [integration] `lcr skill install` with a temp `HOME` where only `~/.claude` exists writes `~/.claude/skills/lcr/SKILL.md` and no other agent's file. `--agent pi` writes only pi's file.
- [integration] `lcr skill install` doesn't overwrite an existing `SKILL.md` without the marker, and exits non-zero naming the file. It does overwrite one that has the marker.
- [integration] `lcr skill install --project` writes both project paths inside the repo.

## M17: Spec updates and the pre-launch checklist

- [ ] Status

**Spec changes**
- **PRD.md**
  - §5: the Author can reopen.
  - S1: Drafts include the Reviewer's pending resolve and reopen.
  - ST2/ST3: the Reviewer's resolve and reopen apply on Submit, and the Author's take effect immediately. An Author's Comment on a Resolved Thread doesn't reopen it. A stale pending change is skipped at Submit.
  - ST5: reopen and resolve never count toward waiting-on.
  - P4: add reopen.
  - §9: add `lcr agent reopen`, and `lcr server start --no-open-browser` along with printing the URL.
- **DESIGN.md**
  - §5.1: the new `threads.ts` and `waiting-on.ts` rules.
  - §5.2 and §5.3: the snapshot tree per sync (`add -A`, `write-tree`, reads keyed by snapshot, `<data>/objects` wiped at start). File listing comes from the snapshot tree.
  - §5.4: the `pending_status` column, and `submission_id` null for Author Comments.
  - §5.6: the final route list, the `X-Lcr-Agent` header and the error codes.
  - §5.7: `--no-open-browser` and printing the URL.
  - §6: the CLI changes.
  - §7: pending status changes in the UI, and CSS Modules.
  - §9: the test levels (real dependencies, `app.request()`, component tests, tarball e2e), CI on Node 24 and Ubuntu, Biome and dependency-cruiser.
  - §10: in the MVP, snapshots last only as long as the server process. Keeping them for v1 stays deferred.
- **GLOSSARY.md**
  - **Draft**: now also covers a pending status change.
  - **Waiting on**: the latest submitted Comment decides; reopen doesn't count.
  - **Resolved**: any participant may reopen it.
- **ADRs**
  - Amend 0005 to cover `add -A` and `write-tree`.
  - Add 0006: "The loaded diff is read from a per-sync snapshot tree."
  - Add 0007: "The Reviewer's status changes are Drafts. The Author's are immediate."
- **AGENTS.md**: remove the plan link once this file is deleted.

**Manual pre-launch checklist**
- [ ] Check each skill path in `AGENT_SKILL_DIRS` against the real Claude Code, Codex, Antigravity and pi, and update the table.
- [ ] PRD §12 acceptance: each of the four agents, given only the Agent Skill, runs `lcr agent pending` once when asked, then comments and resolves, across two Submissions.
- [ ] Do a run from `lcr server start` to the first Submission on macOS, and time it from start to first Submission (target: under one minute).
- [ ] Choose the npm package name (PRD §13.1) and remove `"private": true`.
