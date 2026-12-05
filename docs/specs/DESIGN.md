# Technical design: lcr — Local Code Review

| | |
|---|---|
| **Status** | Draft 1 |
| **Date** | 2026-11-28 |
| **Requirements** | [PRD.md](./PRD.md). Requirement ids (D1, T4, SEC2, …) refer to it. |
| **Vocabulary** | [GLOSSARY.md](../../GLOSSARY.md) |
| **Decisions** | [adr/](../adr/) |

This document covers the high-level design of the MVP: the technology stack, the components and what each is responsible for, and the constraints they must respect. It sets out shape and rules, not exact schemas or routes, which will settle during implementation.

## 1. Hard constraints

These apply to every component. A change that breaks one needs an ADR.

| #   | Constraint                                                                                                                                   | Source                  |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| C1  | lcr never writes to the working tree, the real index, refs or the repo's object store. All git calls run with `GIT_OPTIONAL_LOCKS=0`.        | ADR 0003, DS2, ADR 0005 |
| C2  | Node ≥ 24 is the only supported runtime. Runtime code uses Node built-in APIs only, never Bun-only ones.                                     | ADR 0004                |
| C3  | No native addons anywhere in the runtime dependency tree: no `postinstall`, `node-gyp` or prebuilt `.node` files. This keeps `npx` reliable. | §8                      |
| C4  | The published package has **zero runtime `dependencies`**. Everything is bundled into `dist/`.                                               | §8                      |
| C5  | By default, zero outbound network calls at runtime. Telemetry export is opt-in only and has no built-in destination.                         | SEC4                    |
| C6  | The server is the only process that reads git or the filesystem for review purposes, and the only writer of review data.                     | §3                      |
| C7  | A mutating request returns 2xx only after its effect is committed to disk.                                                                   | §5.4                    |
| C8  | User- and agent-written Markdown is rendered with raw HTML disabled, and the UI loads nothing that isn't same-origin.                        | SEC4, SEC5              |
| C9  | Requires `git` ≥ 2.30 on `PATH`.                                                                                                             | §5.3                    |

## 2. Technology stack

| Concern | Choice | Notes |
|---|---|---|
| Language | TypeScript | Shared across server, CLI and UI. |
| Dev tooling and bundler | Bun | `bun build --target=node` for server and CLI. Not a runtime target (ADR 0004). |
| Runtime | Node ≥ 24 | `#!/usr/bin/env node`. `bunx` users run under Node through the shebang. |
| HTTP server | Hono on `@hono/node-server` | Routing, middleware, `@hono/zod-validator`, `streamSSE`. |
| Schemas and contracts | Zod | One definition shared by server, CLI and UI (and the future MCP adapter). |
| Storage | SQLite via `node:sqlite` (`DatabaseSync`) | Prepared statements, handwritten SQL migrations, and Zod schemas from `shared`. |
| VCS | The user's `git` binary through `child_process.execFile` (no shell) | ADR 0005. |
| File watching | chokidar v4 (bundled) | Only a hint. Git is the source of truth. |
| CLI parsing | commander (bundled) | Nested `server`/`agent`/`skill` commands and generated help. |
| UI | React, Vite, TypeScript | Static SPA served by the server. |
| UI server state | TanStack Query | SSE invalidations map to `invalidateQueries`. |
| UI local state | React state (Zustand if it grows) | No Redux. |
| UI styles | CSS Modules | Shiki tokens map to CSS classes too. |
| Diff and file view | Custom, on TanStack Virtual | Renders one selected file at a time; off-the-shelf diff components can't comment on any line of any file (T2). |
| Syntax highlighting | Shiki (JS regex engine, main thread), with grammars bundled as lazy chunks | Works offline (D3); no WASM or Web Worker needed for single-file highlighting. |
| Markdown | react-markdown, no `rehype-raw` | C8. |
| Tests | Vitest (under Node), @testing-library/react with happy-dom, Playwright | §9. |
| Lint and format | Biome | |
| Import boundaries | dependency-cruiser | Enforces the table in §4. |
| CI | One GitHub Actions job on Node 24 and `ubuntu-latest` | §9. |

## 3. Process topology

```
 Browser (SPA)                      lcr agent …             lcr server stop
 cookie auth                        bearer token            bearer token
   │ /api/v1/ui/* ▲ SSE ui/events     │ /api/v1/agent/*       │ /api/v1/control/*
┌──┼──────────────┼───────────────────┼───────────────────────┼─── server process, one per Workspace ──┐
│  ▼              │                   ▼                       ▼                                        │
│ ┌───────────────┴───────────────────────────────────────────────────┐ events  ┌──────────┐           │
│ │    http: routes, auth + security middleware, ui/events stream     │◀────────│ EventBus │           │
│ └─────────────────────────────┬─────────────────────────────────────┘         └──────────┘           │
│                               │                                                    ▲   ▲             │
│                               ▼                                                    │   │             │
│                     ┌───────────────────┐               publish                    │   │             │
│                     │   ReviewService   │──────────────────────────────────────────┘   │             │
│                     └─┬───────────┬─────┘                                              │             │
│                       │           ▼                                                    │ disk-changed│
│                       │ ┌─────────────────────┐                                  ┌─────┴─────┐       │
│                       │ │ review (pure rules) │                                  │  Watcher  │       │
│                       │ └─────────────────────┘                                  └─────▲─────┘       │
│                       │                                                                │             │
│                       ▼                                                       working tree, git dir  │
│               ┌─────────────────────────────────────────────────┐                                    │
│               │ storage: Store (SQLite)   ·   io/vcs: Vcs (git) │                                    │
│               └─────────────────────────────────────────────────┘                                    │
│                                                                                                      │
└──────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **Server process (one per Workspace).** Everything inside the box runs in a single Node process, in the foreground (W2). The Watcher is part of this process, not a separate one. The server also serves the UI's static files.
- **Requests drive all the work.** `http` passes each request to `ReviewService`. It applies the review rules, commits to the Store, then publishes an invalidation. The diff is computed and anchors are relocated only when a request needs them (§5.2), never in the background.
- **File changes only raise a flag.** The Watcher publishes `disk-changed` and does nothing else. The UI then shows a **Reload** banner. The diff on screen never changes until the Reviewer clicks it (D6).
- **Live updates.** The EventBus runs in-process. `ReviewService` publishes to it only after its transaction commits. `http` subscribes to it and forwards each event to every browser connected to `GET /api/v1/ui/events` (§5.6). Agents don't subscribe. Their reads relocate anchors first instead (§5.2).
- **CLI.** `lcr agent *` commands are stateless HTTP clients. Only `server start|stop` and `skill install|print` do local work: process management and copying files.
- **UI.** A static SPA with no authoritative state. Everything it shows comes from the API.

Because of C6 there is one writer, so no file locking is needed, and the CLI and UI can't disagree.

## 4. Repository layout

A single repo with a single `package.json`. Folders are grouped by what they ship in (server, CLI, UI) and named for what they contain.

```
src/
  main.ts        bundle entrypoint: wires cli and server/main.ts
  server/
    main.ts      composition root: wires the adapters into the services; exports startServer and findRunningServer
    http/        Hono app, routes, auth and security middleware, SSE stream
    services/    ReviewService, EventBus
    review/      pure rules, one file per concept: lifecycle.ts, threads.ts,
                 anchors.ts, waiting-on.ts, todo.ts
    io/
      vcs/       Vcs port and git implementation
      watch/     chokidar adapter
    storage/     SQL migrations, Store implementation (node:sqlite)
    process/     server.json descriptor, startup lock, liveness, shutdown
  cli/           commander commands, HTTP client, pending formatter
  ui/            React SPA (Vite)
  shared/        Zod API contracts and types used by server, CLI and UI
skill/           SKILL.md (the single source for skill install and skill print)
```

dependency-cruiser (`.dependency-cruiser.cjs`) enforces the boundaries, and CI fails on a violation:

| Folder | May import |
|---|---|
| `src/main.ts` | `cli`, `server/main.ts` |
| `server/main.ts` | Any `server/*` folder. It is the only file that does. |
| `server/http` | `server/services`, `shared` |
| `server/services` | `server/review`, `server/io`, `server/storage`, `shared` |
| `server/review` | `shared` types only, and no `node:*`, so the rules stay pure. |
| `server/io`, `server/storage`, `server/process` | `shared` only. Never `services` or `http`. |
| `cli` | `shared` only |
| `ui` | `shared` only |

`src/ui` has its own `tsconfig.json` with DOM types, while the rest of `src/` uses Node types. Vite's `root` points at `src/ui`.

If the UI toolchain starts to get in the way, the repo can move to a Bun workspaces monorepo without changing the published package.

## 5. Server components

The server is built as ports and adapters, in three layers:

- **Review rules** (`src/server/review`) are pure functions over data. They do no IO, so they can be unit-tested without git, disk or fakes.
- **Services** (`src/server/services`) carry out each operation: they read through ports, apply the rules, write, and publish.
- **Adapters** implement the ports the services depend on: `Vcs` and `Store`. jj support (PRD §14.2) becomes another `Vcs` implementation. `EventBus` is a small concrete in-memory emitter, and clock/id generation are defaulted function parameters (`now = Date.now`, `newId = ulid`) rather than separate ports.

`http` and the Watcher are the two inbound adapters: `http` calls `ReviewService`, and the Watcher invokes its `onChange` callback (wired to `EventBus` in `server/main.ts`).

### 5.1 Review rules (`src/server/review`)

The rules take state and return decisions or new state. They call no ports. There is one file per concept:

- **`lifecycle.ts`: the Review lifecycle (R1–R5).** A Review starts on the first Thread and pins the Base the Reviewer's loaded diff was computed against (§5.2). If a Review has never been Submitted and its last remaining Draft Thread is deleted, the Review is discarded and the Base is unpinned. Otherwise it completes only on the Reviewer's request, after listing Open Threads and the number of unsubmitted Drafts for confirmation. Unsubmitted Drafts stay in the Completed Review as Drafts.
- **`threads.ts`: Threads, Drafts, Submission and status (T1, S1–S4, ST1–ST4).** A new Thread is a Thread plus its first Draft Comment, and agents can't see it until it is Submitted.
  - **The Reviewer's resolve and reopen are Drafts.** A Thread holds at most one pending status change (`resolve` or `reopen`), visible only to the Reviewer. It is allowed only on a Thread that has been Submitted, and not towards the state the Thread is already in.
  - **Submission** marks every Draft Comment submitted and applies the pending status changes. A change whose target state already holds by then (say, the Author resolved first) is skipped, and the original resolver and time are kept (ST4). A Reviewer Comment on a Resolved Thread reopens it. If a Thread has both a reply and a pending `resolve`, the resolve wins: the Thread ends up Resolved with the reply as its closing Comment.
  - **The Author's resolve and reopen take effect immediately.** One whose target state already holds succeeds with `changed: false`; any Comment it carries is still posted. An Author's Comment on a Resolved Thread leaves it Resolved.
- **`waiting-on.ts`, `todo.ts`: derived views.** "Waiting on" (ST5), the Author's to-do list (P1) with its empty reason, and the U4 count are always **computed, never stored**. An Open Thread waits on the opposite role from whoever wrote its latest submitted Comment. Resolve and reopen never count. A Resolved Thread, or one with no submitted Comment, waits on no one.
- **`anchors.ts`: anchor relocation (T3–T5).** Given the snapshot tree's renames and file contents (§5.3), it returns each Thread's new position. It searches for the snapshot rather than replaying edits, so it doesn't depend on any earlier run and can run whenever a sync needs it (§5.2):
  - **Base-side anchors never move.** The Base is pinned, so its content can't change. The only exception is if the pinned Base has been pruned by `git gc`, in which case Base-side Threads become Outdated and fall back to their snapshots (§5.3).
  - **Working-tree-side anchors:**
    1. Follow git's rename for the path: look up the anchor's `base_path` (the file's path in Base, recorded at creation from the loaded diff's rename map) in the sync's renames so chained renames (`a.ts → b.ts → c.ts`) still resolve; fall back to `path` if `base_path` is null (e.g. a brand-new file, whose later renames git cannot detect against Base).
    2. Search the current file for an exact match of the anchored lines' snapshot.
    3. If there are several matches, prefer the one whose surrounding context also matches, then the one nearest the last known position.
    4. If there is no match, set `outdated` and keep the last known position (T5).
  - **CRLF** is stripped for matching only.
  - **Outdated can clear.** A Thread whose snapshot matches again is no longer Outdated.

### 5.2 Services (`src/server/services`)

- **`ReviewService`** handles every API operation.
  - **Role enforcement by API surface (§5 of the PRD).** It exposes Reviewer operations and Author operations as separate entry points. The Author's entry points have no create, Submit or complete operations and no Drafts at all. Their resolve and reopen take effect immediately.
  - **Mutations.** Each one loads state from the Store, applies the rules, writes in one transaction (§5.4), then publishes to the EventBus.
  - **Sync.** A sync takes a snapshot tree of the working tree and diffs the Base against it (§5.3), relocates anchors against that same tree (§5.1), and writes `cur_*`/`outdated` in one transaction. It runs synchronously inside the request that needs it, and syncs run one at a time behind an in-process mutex:
    - **UI Reload** (`GET ui/diff`) syncs, then returns the diff together with its Base, its snapshot id, and the Thread positions and Outdated flags for that diff.
    - **Agent reads** (`pending`, `threads/:id`) sync first, so an agent that has just edited code gets anchors that match the disk without anyone clicking Reload.
    - **Creating a Line Thread** syncs straight after, to compute its current position (below).
    - A sync publishes nothing. The Watcher has already told the UI that the disk changed, and the UI picks up the new positions on its next Reload.
  - **Creating a Thread from the loaded diff.** The diff in the browser may be behind the disk, so line numbers alone could attach a Thread to the wrong code. The browser therefore sends the T3 snapshot of the lines it showed the Reviewer: the anchored lines and their surrounding context, plus the line range. The server stores both the original anchor (`path, side, start..end`) and the relocated position (`cur_path, cur_start..cur_end, outdated`) computed against the current disk straight away (T4, T5). The Reviewer is never blocked or asked to reload first, and the UI keeps rendering the new Thread at its original `start..end` until the next Reload (§7).
    - **The first Thread pins the Base the loaded diff was computed against** (R2). Each diff response says which Base that was. If that commit no longer exists, creating the Thread fails and the UI asks the Reviewer to reload.
    - **The browser's snapshot is trusted.** Only the Reviewer can send it (cookie auth), and they're the one who decides where the Thread goes.
- **`EventBus`** is in-process publish/subscribe.
  - Events are small invalidations: `disk-changed`, `review-changed`, `thread-changed {id}`, `drafts-changed`.
  - `ReviewService` publishes only after its transaction commits, so a client that refetches always sees the change. The Watcher's `onChange` callback (wired in `server/main.ts`) publishes `disk-changed` (§5.5).
  - `http` is the only subscriber (§5.6).

### 5.3 Vcs adapter (`src/server/io/vcs`)

The `Vcs` port is designed with jj's model in mind (PRD §10). The MVP has only the git implementation, which:

- **Resolves the Workspace (W1, W7).** It runs `git rev-parse --show-toplevel`, then `realpath`. The data folder is named with the first 16 hex characters of the SHA-256 of the canonical path (DS1).
- **Checks git once per process.** `git --version` must be ≥ 2.30. Otherwise commands fail with `lcr needs git ≥ 2.30 on PATH`.
- **Computes the diff from a snapshot tree, using a private index and object directory** (ADR 0005, ADR 0006). Every git call sets `GIT_INDEX_FILE=<data>/scratch-index`, `GIT_OBJECT_DIRECTORY=<data>/objects`, `GIT_ALTERNATE_OBJECT_DIRECTORIES=<repo objects>` and `GIT_OPTIONAL_LOCKS=0`. Each sync:
  1. Copies the real index, found with `git rev-parse --git-path index`, to `<data>/scratch-index`. If there is no real index, it starts empty.
  2. Counts the untracked, non-ignored files, and stops if there are too many (D4, below).
  3. Runs `git add -A` into the scratch index. The blobs for every changed and untracked file land in `<data>/objects`.
  4. Runs `git write-tree`. The resulting tree is the **snapshot tree**, a frozen copy of the working tree at that moment.
  5. Runs `git diff -M -z <base> <snapshot>`.

  This covers staged, unstaged and untracked changes, git's rename detection and `.gitignore` (D1, D3). The diff response names the snapshot id.
- **Keeps snapshots only for the life of the process.** `<data>/objects` is deleted and recreated when the server starts. No snapshot id is stored in SQLite, so after a restart the UI simply loads a new diff.
- **Pins the Base.** It records `HEAD`'s SHA. In an empty repo it uses the empty tree from `git hash-object -t tree /dev/null`, which gives the right id for both SHA-1 and SHA-256 repos.
- **Reads content from trees, never from disk.** Base-side content comes from the Base tree and working-tree content from a snapshot tree, both through `git cat-file`. Every read for the loaded diff (file text, expanded context, **Load anyway** and the tree) names the snapshot id, so it always matches the diff on screen (D6), and anchors relocate against the same tree.
- **Lists files** from the snapshot tree (`git ls-tree -r`), which holds the tracked plus untracked-not-ignored files, for the tree (U1) and the fuzzy finder (U2).
- **Handles repo states:**

  | State | Behaviour |
  |---|---|
  | Conflicts | `git ls-files -u -z` drives the D5 banner. Conflict markers show as ordinary content. |
  | Base missing (DS5) | Each sync checks `git cat-file -e <base>^{tree}`. If it fails, the diff returns a typed `base-missing` error and the UI shows a banner. Threads, Comments and Submit keep working, and working-tree anchors still relocate. Base-side Threads become Outdated and fall back to their snapshots, so `pending` still works. |
  | Detached HEAD, rebase, merge | No special handling (D5). |
  | Linked worktrees | Index path from `--git-path index`. The watcher covers `--git-dir` and `--git-common-dir`. |
  | Submodules | A pointer change is listed as `Subproject a1b2→c3d4`. lcr doesn't descend into the submodule. |
  | Symlinks | Shown as a change to the target text. |

- **Decides what is reviewable (D4).**
  - **Binary files:** `numstat` reports them as `-`. Invalid UTF-8 is also treated as binary, giving "changed, not reviewable".
  - **Large files:** a file over 1 MB or 20k lines is collapsed with a **Load anyway** button, and can be commented on once loaded.
  - **Lockfiles and generated files:** recognised from a static built-in list of lockfiles and common generated patterns, and collapsed by default.
  - **Too many untracked files:** more than 5,000 stops the sync before `git add -A` and triggers a banner ("did you forget a `.gitignore`?") instead of stalling.

### 5.4 Store (`src/server/storage`)

- **One database per Workspace,** `<data>/lcr.db`, holding the active Review and all Completed Reviews (R4). It is opened with `journal_mode=WAL`, `synchronous=FULL` and a `busy_timeout`. The single `node:sqlite` ExperimentalWarning is suppressed at startup; because ESM static `import` declarations hoist before runtime code, the storage module (or `node:sqlite`) is loaded via dynamic `await import(...)` after patching `process.emitWarning`.
- **Migrations:** handwritten SQL strings in `migrations.ts`, applied in one transaction at startup by a small migrator keyed on `PRAGMA user_version`. If an older lcr opens a newer database, it refuses with "upgrade lcr".
- **Durability (C7, NFR durability):** each mutating request is one transaction. Submit and Complete Review are each a single transaction, so they are atomic. Services respond / publish invalidations only after the commit (§5.2).
- **Data directory:** created `0700`. Descriptor and metadata files (`server.json`, `workspace.json`) are `0600` (DS4). `workspace.json` records `{workspace, lastStartedAt, lastStoppedAt?}` alongside `lcr.db` so orphaned folders can be inspected by hand without `sqlite3` (DS3).

**Schema** (indicative):

| Table | Columns |
|---|---|
| `reviews` | `id, base_sha, started_at, completed_at?` |
| `threads` | `id, review_id, kind (line\|workspace)`; original anchor `path, base_path?, side, start, end, snapshot, context_before, context_after`; current position `cur_path, cur_start, cur_end, outdated`; `status, resolved_by_role, resolved_by_label, resolved_at, reopened_at`; the Reviewer's Drafted status change `pending_status? (resolve\|reopen)` |
| `comments` | `id, thread_id, role, label, body, state (draft\|submitted), submission_id? (null for Author Comments), created_at, updated_at` |
| `submissions` | `id, review_id, submitted_at` |

**Ids.**
- **Thread ids** are a Workspace-wide integer sequence, shown as `#12`. The CLI accepts `12` or `#12`. Numbers are never reused across Reviews, so an id from an old Review fails clearly instead of hitting the wrong Thread.
- **Reviews, Comments and Submissions** get internal ULIDs that agents never type.

### 5.5 Watcher (`src/server/io/watch`)

The Watcher runs inside the server process. Its only job is to tell the UI that the disk may have changed.

- **chokidar v4** watches the Workspace. Its `ignored` predicate is fed from a `getIgnoredDirs` callback (wired to `Vcs` in `server/main.ts`) returning git's list of ignored directories, so we never descend into `node_modules`, `target` and similar. That list is refreshed when a `.gitignore` changes. Raw `fs.watch({recursive})` is ruled out because on Linux it can't skip ignored trees and runs into inotify limits.
- The git dir and common dir are also watched, read-only, specifically for `HEAD`, `index`, and `refs/` (explicitly excluding `.git/objects` so large repos don't exhaust Linux inotify limits).
- **Events are only hints.** On any event the Watcher invokes its `onChange` callback (wired in `server/main.ts` to publish `disk-changed` to `EventBus`), at most once every ~250 ms. It doesn't report what changed or check whether the diff actually changed. Git stays the source of truth, and it is only read on a sync (§5.2).
- **False positives are accepted.** A save that changes nothing, or a change to an ignored path chokidar still sees, shows the Reload banner anyway. Reloading costs one diff.
- **Target:** the banner appears within about 1 s of a change on disk (NFR responsiveness).
- The data directory lies outside the Workspace (ADR 0002) and the private index keeps git from touching `.git` (ADR 0005), so a sync doesn't trigger the Watcher.

### 5.6 HTTP layer (`src/server/http`)

All routes are under `/api/v1/`. There are three separate route trees, each with its own authentication, and the role is implied by the tree:

| Tree | Auth | Acts as | Shape |
|---|---|---|---|
| `ui/*` | Cookie | Reviewer | `GET state` (Review, Threads with Comments and the Reviewer's Drafts, waiting-on count), `GET diff` (syncs; returns the diff, its Base, its snapshot id and Thread positions), `GET diff/file?snapshot&path` (hunks of one collapsed file, for **Load anyway**), `GET file?snapshot&path&side`, `GET tree?snapshot`; `POST threads` (the first one starts the Review), `POST threads/:id/comments`, `PATCH`/`DELETE comments/:id` (Drafts only); `PUT`/`DELETE threads/:id/pending-status` (Drafted resolve or reopen); `POST submit`; `POST review/complete`; `GET events` (SSE) |
| `agent/*` | Bearer token | Author | `GET pending` (syncs), `GET threads/:id` (syncs), `POST threads/:id/comments`, `POST threads/:id/resolve`, `POST threads/:id/reopen` (both immediate, returning `changed`) |
| `health`, `control/*` | Bearer token | — | `GET health` (reports the Workspace), `POST control/shutdown` |

- **Contracts.** Requests and responses are validated with Zod schemas from `src/shared`. The API returns structured data only. Formatting the `pending` text is the CLI's job.
- **Errors** share one shape, `{ error: { code, message } }`, where `code` is a closed `ErrorCode` enum in `shared`: `unauthorized` (401, missing or wrong cookie or bearer token), `forbidden` (403, a failed `Host` or `Origin` check), `internal` (500, details only in the server log), `not-found` (404, also any unknown route), `invalid-state` (409, such as editing a submitted Comment or Drafting a status change on a never-submitted Thread), `base-missing` (409, creating the first Thread against a Base that no longer exists), `open-threads` (409, completing with Open Threads and no confirmation; carries the Open Thread ids and Draft count) and `thread-in-completed-review` (410). A malformed body gets 400 with the Zod issue. To the Author, a never-submitted Thread is `not-found`.
- **Agent label.** The CLI sends the agent's label (`--as` / `LCR_AGENT`) in the `X-Lcr-Agent` header: 1–64 printable characters, defaulting to `agent`.
- **SSE.** The browser opens one `EventSource` on `GET /api/v1/ui/events`. It is authenticated by the cookie, like any other `ui/*` route.
  - The handler subscribes to the EventBus (§5.2) and writes each event to the open response.
  - Events carry nothing beyond ids, and the client refetches, so the REST endpoints stay the only source of truth.
  - Only the UI subscribes. `agent/*` has no event stream (P3).
- **Security middleware (SEC1–SEC3):**
  - The server binds `127.0.0.1` on a random free port (W4).
  - `Host` must be exactly `127.0.0.1:<port>` or `localhost:<port>`.
  - Every non-GET request on cookie-authenticated (`ui/*`) routes must have `Origin` equal to `http://<Host>`. Bearer-authenticated (`agent/*`, `control/*`) routes reject any request carrying an `Origin` header. No CORS headers are ever sent.
- **Browser token handshake (SEC2):**
  1. The browser opens `http://127.0.0.1:<port>/?t=<token>`.
  2. The server checks the token and sets `lcr_<port>=<token>` with `HttpOnly; SameSite=Strict; Path=/`. The cookie name includes the port because cookies are scoped by host, not port, and every lcr server shares `127.0.0.1`.
  3. The server answers with a 303 redirect to `/`, which removes the token from the address bar.
  4. The token is 32 random bytes, base64url-encoded, and new on every launch.
- **File-access safety.** `file` and `tree` read blobs from the Base or snapshot tree, never files on disk, so they only serve paths that are tracked, or untracked but not ignored. They answer 404 for `..`, absolute paths and paths not in the tree, so ignored files such as `.env` can't be fetched. A symlink is never followed: its response is its target text.
- **Static UI.** The server serves `dist/ui/`, resolved relative to `import.meta.url`, with a strict CSP: `default-src 'self'; connect-src 'self'`, no inline scripts. Shiki renders tokens as React elements (or CSS classes) rather than raw HTML with inline `style` attributes. This enforces C5 and C8 in the browser.

### 5.7 Server process (`src/server/process`)

- **Descriptor.** Once the server is listening, it atomically writes `<data>/server.json` (`{pid, port, token, workspace, version, startedAt}`, mode `0600`) and updates `<data>/workspace.json` (`{workspace, lastStartedAt}`, mode `0600`) for manual orphan inspection (DS3). Because the CLI and server ship together, CLI commands (other than `lcr server stop`) check `server.json`'s `version` against their own and exit non-zero on a mismatch, prompting the user to restart the server (`lcr server stop` then `lcr server start`) or ensure both are on the same version.
- **Liveness.** "A server is running" means `GET /api/v1/health` answers with the token and reports the same Workspace. A pid check alone isn't enough, because pids get reused.
- **Startup race.** Concurrent starts are serialised with an `O_EXCL` lock file, `<data>/start.lock`, holding the starter's pid. A start that finds the lock held waits for it, then checks again for a healthy server. A lock whose pid is dead or that is older than 30 s, and a descriptor whose health check fails, are taken over.
- **URL.** `lcr server start` always prints the tokenised URL to stderr, and opens the browser to it unless `--no-open-browser` is given.
- **Already running (W3).** `lcr server start` does the same for the running server and exits 0.
- **Stop.** `lcr server stop` calls the authenticated `POST /api/v1/control/shutdown` rather than sending a signal, so it also works on Windows (best-effort). A graceful shutdown (also on SIGINT/SIGTERM) deletes `server.json` and updates `workspace.json` with `lastStoppedAt` before the shutdown request is answered, then closes the server. With no server running, `lcr server stop` says so and exits 0.

### 5.8 Logging

- **MVP:** structured JSON logs to `stderr` (the server runs in the foreground).
- **Later:** file logging and opt-in OpenTelemetry export can be added when needed. Any telemetry export must be opt-in only (env var or config) and lcr ships no default endpoint (C5).

## 6. CLI (`src/cli`)

- **Entry point.** commander provides the command tree from PRD §9. Bare `lcr` prints help that mentions `lcr server start` (W8). The ST2 encouragement to resolve with a closing Comment goes in `resolve`'s help.
- **Finding the server (W5, W6).**
  1. Resolve the Workspace from the current directory (§5.3).
  2. Read `server.json`.
  3. Call the API with the bearer token.
  4. If no server answers, exit non-zero with `run "lcr server start" in this Workspace`.
  
  Agent commands never start a server.
- **Arguments.** `--as <label>` / `LCR_AGENT` (default `agent`) is sent with every agent request as `X-Lcr-Agent`. `comment` reads Markdown from its argument or from stdin (`-`). `resolve` and `reopen` take an optional `-m <markdown>` Comment, take effect immediately, and report when nothing changed. `server start` takes `--no-open-browser`.
- **Output.** `pending` and `show` turn the API's JSON into plain text formatted for an LLM to read (P2), or print the JSON unchanged with `--json`. An empty list gives the reason the API reports: no active Review, nothing Submitted yet, all Threads are Resolved, or every Open Thread is waiting on the Reviewer.
- **No waiting.** No command polls or blocks (P3). Every command returns, or fails with a useful hint, within a few seconds.

## 7. UI (`src/ui`)

- **Shell.**
  - File sidebar: changed files, a toggle for the full tree, and a **Commented** group (U1).
  - Fuzzy finder over the Workspace tree (U2).
  - Thread panel with filters and a sort by latest activity (U3).
  - Tab title showing the Open Threads waiting on the Reviewer (U4).
  - Keyboard navigation (U5).
- **Diff and file view.** A custom renderer virtualised with TanStack Virtual, rendering one selected file at a time. It has unified and split layouts and expandable context, and the same full-file view serves unchanged files, so any line on either side can be commented on (T2).
- **Highlighting.** Shiki runs on the main thread using its JS regex engine (`createJavaScriptRegexEngine`, no WASM), highlighting only the active file. Grammars and themes are lazy chunks under `dist/ui/`, so nothing is fetched from outside.
- **Styles.** CSS Modules.
- **Data.** TanStack Query against the `ui/*` routes. Every file, context and tree read names the snapshot id of the loaded diff. One `EventSource` on `ui/events` maps each event to `invalidateQueries`, with one exception:
  - **`disk-changed` doesn't invalidate.** It sets a "files changed on disk" flag that shows a banner with a **Reload** button. Reload clears the flag before it refetches the diff, so a change that lands during the reload brings the banner back.
  - **Positions belong to the loaded diff.** Thread positions and Outdated flags come only from the diff response (`GET ui/diff`). Comments, status and waiting-on refresh live, but a Thread never moves on screen until Reload. A newly created Thread is placed at the original `(path, side, start..end)` the Reviewer clicked on the loaded diff (ignoring the server's relocated `cur_*` and `outdated` values) until the next Reload, so it stays lined up with the code being shown.
  - "Files changed on disk" is deliberately not called Outdated. Outdated is a per-Thread flag (glossary).
- **Thread status.** A Thread card offers Comment, Comment and resolve, Comment and reopen, and resolve or reopen without a Comment. A Drafted change shows as "Will resolve on Submit" (or reopen) with Undo. A reopen without a Comment shows the hint "the Author won't see this until you add a Comment". The card shows who resolved the Thread and when (ST4).
- **Complete Review** opens a dialog listing the Open Threads and the number of unsubmitted Drafts (R3).
- **Markdown.** react-markdown with raw HTML disabled, links limited to `http(s)` and `mailto`, and no images (C8). Fenced code goes through Shiki (T6).
- **Read-only (U6).** The UI offers no action that writes to the working tree or the repository.

## 8. Agent Skill and build

- **Agent Skill.** `skill/SKILL.md` is the single source. It is inlined into the bundle, so `lcr skill print` (A3) and `lcr skill install` (A2) can't drift apart. The content follows PRD A1.
- **Skill install table.** A TS constant maps `agent → { detect, userDir, projectDir }` for Claude Code, Codex, Antigravity and pi.
  - **detect:** an agent counts as installed if its config dir exists or its binary is on `PATH`.
  - **Install:** writes `<dir>/lcr/SKILL.md`, overwriting only a file that lcr wrote before (checked with a marker comment).
  - **Project installs:** `--project` writes both the Claude Code path and the shared `.agents/skills/` path where they differ.
  - **Paths are provisional** until each one is checked against the real agent (PRD §13.2).
- **Build.**
  - `bun build src/main.ts --target=node --format=esm` produces `dist/lcr.js`, with a node shebang and every dependency inlined.
  - `vite build`, with `root` set to `src/ui`, produces `dist/ui/`.
  - `bun scripts/build-cli-bin.ts` (`build:cli-bin`) compiles a self-contained host-platform `dist/lcr` binary via `Bun.build({ compile })`, replacing `src/server/http/embedded-ui.ts` with `with { type: "file" }` imports for every file in `dist/ui/`.
- **Package.** `"bin": {"lcr": "dist/lcr.js"}`, `"files": ["dist/lcr.js", "dist/ui"]` (so `dist/lcr` is never packed), `"engines": {"node": ">=24"}`, no `dependencies` (C4). The npm package name is still open (PRD §13.1).

## 9. Testing

- **Runner.** Vitest under Node, for both the server and the UI. CI runs on Node only (ADR 0004).
- **Unit tests** cover the review rules: lifecycle, Threads and Submission, waiting-on, to-do list and anchor relocation. They are pure functions, so the tests need no fakes. Unit tests sit next to their source as `*.test.ts(x)`.
- **Service tests** run against a real `node:sqlite` database and real git repos in temp dirs. Fakes are used only to inject failures, such as a Store whose commit throws.
- **HTTP tests** run in-process through Hono's `app.request()`. A real socket is used only where the CLI or process management is involved (start, stop, the start lock, SSE, `lcr agent *` as a child process). For those, a Vitest global setup bundles `src/main.ts` once with `bun build` into `node_modules/.cache/lcr-test/lcr.js`, and the tests run it under Node.
- **UI component tests** use Vitest with @testing-library/react and happy-dom.
- **Integration tests** (`tests/integration/`) build real git repos in temp dirs. Cases include:
  - renames to untracked paths
  - untracked files
  - an empty repo
  - a SHA-256 repo
  - a linked worktree
  - mid-merge conflicts
  - a pruned Base
  - submodules
  - large and binary files
  
  Every integration test that touches git also asserts, through a shared helper, that the repo's index, refs and `.git/objects` are byte-for-byte unchanged (C1).
- **Security tests** cover the Host and Origin checks, the token handshake, path traversal and symlink escape, Markdown with raw HTML (C8), and that the built UI loads nothing cross-origin.
- **Integration tests also cover sync.** After an agent edits code, `pending` returns positions that match the disk with no Reload. A Thread created from a diff loaded before an edit lands on the moved lines, or is Outdated if they're gone.
- **End-to-end tests** (`tests/e2e/`, Playwright and the CLI) cover only the happy paths, and run against the packed tarball installed under Node 24: first Thread, then Submit, agent reply live, Reload banner after an on-disk edit, resolve and Complete Review.
- **Static checks.** Biome lints and formats. dependency-cruiser enforces the import boundaries (§4).
- **CI** is one GitHub Actions job on Node 24 and `ubuntu-latest`: typecheck, lint, boundaries, unit and integration tests, build, then e2e.

## 10. Deferred decisions

These are recorded so nobody assumes them settled:

- **Keeping snapshots.** In the MVP, snapshot trees last only as long as the server process (§5.3). Keeping them, for v1's per-Submission working-tree snapshots (PRD §14.1), is deferred. The private object directory (ADR 0005, ADR 0006) is the leading candidate.
- **Exact payload schemas and the `pending` text layout.** These settle during implementation, within the shape in §5.6 and §6.
- **File logging and opt-in telemetry export** (§5.8).
- **Per-agent skills paths** (PRD §13.2) and **the npm package name** (PRD §13.1). The MVP ships the skill paths as provisional and the package as `private` until both are checked and chosen. Publishing to npm is outside the MVP build.
