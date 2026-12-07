# HTTP API Reference: lcr — Local Code Review

| | |
|---|---|
| **Design** | [DESIGN.md](./DESIGN.md) |
| **Requirements** | [PRD.md](./PRD.md) |
| **Vocabulary** | [GLOSSARY.md](../../GLOSSARY.md) |
| **Source contracts** | [`src/shared/`](../../src/shared/) |

This document specifies every HTTP route exposed by the `lcr` server, including authentication, security rules, inputs, behavior, side effects, response shapes, error conditions, and intended callers.

The server binds `127.0.0.1` on an ephemeral port (`http://127.0.0.1:<port>`). All JSON API routes live under `/api/v1`. Role separation is enforced by route tree: the browser UI calls `/api/v1/ui/*` as the **Reviewer**, while coding agents (via `lcr agent *` or future adapters) call `/api/v1/agent/*` as the **Author**.

---

## 1. Endpoints Index

### Route Trees & Auth

| Tree | Auth | Role | Intended Callers |
|---|---|---|---|
| `/?t=<token>`, `/*` | Query token (handshake) / none (static assets) | — | Browser loading the SPA |
| `/api/v1/health`, `/api/v1/control/*` | Bearer token | — | `lcr` CLI (`server start`, `server stop`, liveness probes) |
| `/api/v1/ui/*` | Cookie (`lcr_<port>`) | Reviewer | Browser SPA |
| `/api/v1/agent/*` | Bearer token | Author | Coding agents via `lcr agent *` (or future MCP adapter) |

### Master Endpoint Table

| Group | Endpoint | Purpose |
|---|---|---|
| **Browser & Static UI** | [Browser Handshake (`GET /?t=token`)](#browser-handshake-get-ttoken) | Exchange launch token for HttpOnly session cookie |
| **Browser & Static UI** | [Static UI (`GET`, `HEAD`)](#static-ui-get-head) | Serve SPA shell, JS/CSS bundles, and Shiki chunks |
| **Health & Control** | [`GET /api/v1/health`](#get-apiv1health) | Liveness and workspace-identity probe |
| **Health & Control** | [`POST /api/v1/control/shutdown`](#post-apiv1controlshutdown) | Cleanly stop the workspace server |
| **Reviewer UI — State & Diff** | [`GET /api/v1/ui/state`](#get-apiv1uistate) | Read active Review, Threads, Drafts, and waiting count |
| **Reviewer UI — State & Diff** | [`GET /api/v1/ui/diff`](#get-apiv1uidiff) | Sync working tree, compute snapshot diff, relocate anchors |
| **Reviewer UI — State & Diff** | [`GET /api/v1/ui/diff/file`](#get-apiv1uidifffile) | Load hunks on demand for a collapsed file |
| **Reviewer UI — State & Diff** | [`GET /api/v1/ui/file`](#get-apiv1uifile) | Read a file blob from Base or snapshot tree |
| **Reviewer UI — State & Diff** | [`GET /api/v1/ui/tree`](#get-apiv1uitree) | List all non-ignored files in a snapshot tree |
| **Reviewer UI — Threads & Comments** | [`POST /api/v1/ui/threads`](#post-apiv1uithreads) | Open a new Line or Workspace Thread with an opening Draft |
| **Reviewer UI — Threads & Comments** | [`POST /api/v1/ui/threads/:id/comments`](#post-apiv1uithreadsidcomments) | Add a Draft reply Comment to an existing Thread |
| **Reviewer UI — Threads & Comments** | [`PATCH /api/v1/ui/comments/:id`](#patch-apiv1uicommentsid) | Edit an unsubmitted Draft Comment |
| **Reviewer UI — Threads & Comments** | [`DELETE /api/v1/ui/comments/:id`](#delete-apiv1uicommentsid) | Delete a Draft Comment (and cascade empty Thread/Review) |
| **Reviewer UI — Pending Status** | [`PUT /api/v1/ui/threads/:id/pending-status`](#put-apiv1uithreadsidpending-status) | Draft a Resolve or Reopen transition for next Submit |
| **Reviewer UI — Pending Status** | [`DELETE /api/v1/ui/threads/:id/pending-status`](#delete-apiv1uithreadsidpending-status) | Undo a drafted Resolve or Reopen |
| **Reviewer UI — Submission & Lifecycle** | [`POST /api/v1/ui/submit`](#post-apiv1uisubmit) | Atomically submit all Draft Comments and pending status changes |
| **Reviewer UI — Submission & Lifecycle** | [`POST /api/v1/ui/review/complete`](#post-apiv1uireviewcomplete) | Complete and archive the active Review |
| **Reviewer UI — Live Updates** | [`GET /api/v1/ui/events`](#get-apiv1uievents) | Stream live SSE invalidation events to the browser |
| **Author (Agent)** | [`GET /api/v1/agent/pending`](#get-apiv1agentpending) | Fetch Open submitted Threads waiting on the Author |
| **Author (Agent)** | [`GET /api/v1/agent/threads/:id`](#get-apiv1agentthreadsid) | Inspect a single submitted Thread with code excerpt |
| **Author (Agent)** | [`POST /api/v1/agent/threads/:id/comments`](#post-apiv1agentthreadsidcomments) | Post an immediate Author reply Comment |
| **Author (Agent)** | [`POST /api/v1/agent/threads/:id/resolve`](#post-apiv1agentthreadsidresolve) | Resolve a Thread immediately (with optional Comment) |
| **Author (Agent)** | [`POST /api/v1/agent/threads/:id/reopen`](#post-apiv1agentthreadsidreopen) | Reopen a Resolved Thread immediately (with optional Comment) |

---

## 2. Common Conventions

### 2.1 Security & Headers

All requests pass through global middleware before route matching:

- **`Host` validation (all routes):** `Host` must be exactly `127.0.0.1:<port>` or `localhost:<port>`. Missing or mismatched `Host` returns `403 forbidden` (blocks DNS rebinding).
- **No CORS:** The server never sends `Access-Control-*` headers.
- **Response hardening headers (all responses):**
  - `Content-Security-Policy: default-src 'self'; connect-src 'self'`
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: no-referrer`
- **`Origin` checks:**
  - **Cookie routes (`/api/v1/ui/*`):** Non-safe methods (`POST`, `PUT`, `PATCH`, `DELETE`) must send `Origin: http://<Host>`. Missing or mismatched `Origin` returns `403 forbidden`. (`GET` and `HEAD` skip this check.)
  - **Bearer routes (`/api/v1/health`, `/api/v1/control/*`, `/api/v1/agent/*`):** Never called from a browser; any request carrying an `Origin` header is rejected with `403 forbidden`.

### 2.2 Authentication

Each server launch generates a fresh 32-byte base64url-encoded secret token, stored in `<data>/server.json` (mode `0600`) and printed in the startup URL.

- **Cookie auth (`/api/v1/ui/*`):** Requires cookie `lcr_<port>=<token>` (set by [Browser Handshake](#browser-handshake-get-ttoken)). The port is included in the cookie name so concurrent servers on `127.0.0.1` do not collide.
- **Bearer auth (`/api/v1/health`, `/api/v1/control/*`, `/api/v1/agent/*`):** Requires header `Authorization: Bearer <token>`.
- Token comparisons are constant-time (SHA-256 + `timingSafeEqual`). Missing or wrong credentials return `401 unauthorized`.

### 2.3 Agent Label Header

Mutating `/api/v1/agent/*` routes accept an optional header:

- **`X-Lcr-Agent`**: Self-reported Author label (1–64 printable ASCII characters `0x20`–`0x7E`, not all whitespace). Defaults to `"agent"` when omitted. Invalid values return `400 invalid-request`.

### 2.4 Error Format & Codes

Every non-2xx API response returns a JSON object with a single top-level **`error`** object:

- **`code`** (`ErrorCode`) — Machine-readable error classification (see table below).
- **`message`** (`string`) — Human-readable explanation of what failed.
- **`issues`** (`unknown[]`, optional) — Zod validation issues; present only on `400 invalid-request` schema/header failures.
- **`openThreadIds`** (`number[]`, optional) — IDs of remaining Open Threads; present only on `409 open-threads`.
- **`draftCount`** (`number`, optional) — Count of unsubmitted Drafts; present only on `409 open-threads`.

| HTTP Status | `error.code` | Meaning |
|---|---|---|
| `400` | `invalid-request` | Malformed JSON body, or path/query/body/header failed Zod validation. |
| `401` | `unauthorized` | Missing or wrong cookie, bearer token, or `?t=` handshake token. |
| `403` | `forbidden` | Failed `Host` or `Origin` check. |
| `404` | `not-found` | Unknown route, missing resource, invalid path, or (for Authors) a never-submitted Thread. |
| `409` | `invalid-state` | Action disallowed in the resource's current state (e.g. editing a submitted Comment, submitting with no Drafts). |
| `409` | `base-missing` | The Base SHA no longer exists in git (e.g. pruned by `git gc`). |
| `409` | `open-threads` | Completing a Review with Open Threads without `confirm: true`; includes `openThreadIds` and `draftCount`. |
| `410` | `thread-in-completed-review` | Target Thread belongs to a Completed Review (Author endpoints). |
| `500` | `internal` | Unexpected server error (details logged to stderr, never returned to clients). |

> Global errors (`401 unauthorized`, `403 forbidden`, `500 internal`) apply to every authenticated endpoint and are omitted from individual endpoint tables below unless noteworthy.

### 2.5 Durability & Live Updates

- Every mutating endpoint commits its change in a single SQLite transaction before returning `2xx`.
- `EventBus` invalidation events (`review-changed`, `thread-changed`, `drafts-changed`) are published only **after** the transaction commits, and streamed to browsers on [`GET /api/v1/ui/events`](#get-apiv1uievents).
- Syncs (computing a snapshot tree and relocating Line Thread anchors) run synchronously inside the requests that need them, serialized by an in-process mutex, and publish no events.

---

## 3. Shared Data Shapes

Types referenced by multiple endpoints are defined here (source schemas live in [`src/shared/`](../../src/shared/)). Shapes used by only one endpoint are documented inline under that endpoint. All timestamps are **Unix epoch milliseconds**.

### CommentDto

A single Comment on a Thread.

- **`id`** (`string`) — Internal ULID identifier of the Comment.
- **`threadId`** (`number`) — Workspace-wide numeric sequence id of the parent Thread.
- **`role`** (`"reviewer" | "author"`) — Participant role that wrote the Comment.
- **`label`** (`string | null`) — Self-reported participant label (e.g. from `X-Lcr-Agent`), or `null`.
- **`body`** (`string`) — Markdown body of the Comment.
- **`state`** (`"draft" | "submitted"`) — Visibility state; `"draft"` Comments are visible only to the Reviewer.
- **`submissionId`** (`string | null`) — Owning Submission ULID for submitted Reviewer Comments, or `null` (for Drafts and Author Comments).
- **`createdAt`** (`number`) — Creation timestamp (Unix epoch ms).
- **`updatedAt`** (`number`) — Last-update timestamp (Unix epoch ms).

### ThreadDto

Reviewer view of a Thread, discriminated by `kind`.

- **`id`** (`number`) — Workspace-wide numeric sequence id of the Thread.
- **`reviewId`** (`string`) — Internal ULID of the owning Review.
- **`kind`** (`"workspace" | "line"`) — Whether the Thread is attached to the overall change (`"workspace"`) or a file line range (`"line"`).
- **`status`** (`"open" | "resolved"`) — Current resolution status.
- **`waitingOn`** (`"reviewer" | "author" | null`) — Computed role currently expected to respond, or `null` when resolved or never submitted.
- **`resolvedByRole`** (`"reviewer" | "author" | null`) — Role of the participant who resolved this Thread, or `null`.
- **`resolvedByLabel`** (`string | null`) — Label of the participant who resolved this Thread, or `null`.
- **`resolvedAt`** (`number | null`) — Timestamp when resolved (Unix epoch ms), or `null`.
- **`reopenedAt`** (`number | null`) — Timestamp when last reopened (Unix epoch ms), or `null`.
- **`pendingStatus`** (`"resolve" | "reopen" | null`) — Reviewer's drafted status transition to apply on Submit, or `null`.
- **`comments`** ([`CommentDto`](#commentdto)[]) — Ordered Comments on this Thread, including Reviewer Drafts.

Additional fields present only when **`kind`** is `"line"`:

- **`path`** (`string`) — Original workspace-relative file path at Thread creation.
- **`basePath`** (`string | null`) — File path in the pinned Base at creation (for renamed files), or `null` for brand-new files.
- **`side`** (`"base" | "work"`) — Diff side where the anchor was created.
- **`start`** (`number`) — Original 1-based inclusive start line number.
- **`end`** (`number`) — Original 1-based inclusive end line number.
- **`snapshot`** (`string[]`) — Exact anchored lines captured at creation (without line terminators).
- **`contextBefore`** (`string[]`) — Surrounding lines immediately preceding the anchor at creation.
- **`contextAfter`** (`string[]`) — Surrounding lines immediately following the anchor at creation.
- **`curPath`** (`string`) — Latest relocated workspace-relative file path.
- **`curStart`** (`number`) — Latest relocated 1-based inclusive start line number.
- **`curEnd`** (`number`) — Latest relocated 1-based inclusive end line number.
- **`outdated`** (`boolean`) — `true` if the anchor could not be located on the latest sync.

### AuthorThread

Author view of a Thread. Includes submitted Comments only; Reviewer Drafts and `pendingStatus` are never exposed.

- **`id`** (`number`) — Workspace-wide numeric sequence id of the Thread.
- **`anchor`** (`"workspace"` or `object`) — `"workspace"` for Workspace Threads, or for Line Threads the current relocated position object:
  - **`path`** (`string`) — Current workspace-relative file path (`curPath`).
  - **`side`** (`"base" | "work"`) — Diff side where the Thread is anchored.
  - **`start`** (`number`) — Current 1-based inclusive start line number (`curStart`).
  - **`end`** (`number`) — Current 1-based inclusive end line number (`curEnd`).
- **`outdated`** (`boolean`) — `true` if the Line Thread's anchor could not be located on the latest sync (always `false` for Workspace Threads).
- **`code`** (`object | null`) — Code excerpt for Line Threads, or `null` for Workspace Threads. One of two shapes:
  - Live excerpt (when anchored lines are readable):
    - **`before`** (`string[]`) — Up to 3 lines immediately preceding `lines`.
    - **`lines`** (`string[]`) — Current anchored lines (`anchor.start..anchor.end`).
    - **`after`** (`string[]`) — Up to 3 lines immediately following `lines`.
  - Fallback excerpt (when Outdated or unreadable):
    - **`snapshot`** (`string[]`) — Original anchored lines captured when the Thread was created.
- **`status`** (`"open" | "resolved"`) — Current resolution status.
- **`waitingOn`** (`"reviewer" | "author" | null`) — Computed role currently expected to respond, or `null`.
- **`comments`** ([`CommentDto`](#commentdto)[]) — Submitted Comments on this Thread in chronological order.

### Hunk

Contiguous unified diff hunk within a file diff.

- **`oldStart`** (`number`) — 1-based starting line number in the Base file (`0` when adding to an empty file).
- **`oldLines`** (`number`) — Number of Base-side lines covered by this hunk.
- **`newStart`** (`number`) — 1-based starting line number in the working-tree file (`0` when deleting everything).
- **`newLines`** (`number`) — Number of working-tree-side lines covered by this hunk.
- **`header`** (`string`) — Optional section heading text following the closing `@@`, or `""` if none.
- **`lines`** ([`DiffLine`](#diffline)[]) — Ordered context, added, and deleted lines belonging to this hunk.

### DiffLine

Single line inside a [`Hunk`](#hunk), discriminated by `kind`.

- **`kind`** (`"context" | "add" | "del"`) — Line change type: `"context"` (unchanged on both sides), `"add"` (added in working tree), or `"del"` (deleted from Base).
- **`oldNo`** (`number`, only when `kind` is `"context"` or `"del"`) — 1-based line number in the Base file.
- **`newNo`** (`number`, only when `kind` is `"context"` or `"add"`) — 1-based line number in the working-tree file.
- **`text`** (`string`) — Line content without trailing newline.
- **`noNewline`** (`true`, optional) — Present when git reports `\ No newline at end of file` for this line.

---

## 4. Browser Bootstrap & Static UI

### Browser Handshake (`GET /?t=token`)

- **Caller & why:** Browser opened by `lcr server start` (or the user opening the printed URL) to establish an authenticated session without leaving the secret token in the address bar.
- **Inputs:**
  - **`t`** (`string`, query, optional) — Server launch token. When omitted, falls through to [Static UI](#static-ui-get-head).
- **Behavior:**
  - Validates `t` in constant time.
  - Sets `Set-Cookie: lcr_<port>=<token>; HttpOnly; SameSite=Strict; Path=/`.
- **Response (`303 See Other`):** Empty body with `Location: /`.
- **Errors:** `401 unauthorized` if `t` does not match the server token.

### Static UI (`GET`, `HEAD`)

Matches any non-`/api/v1` path.

- **Caller & why:** Browser loading the SPA shell (`index.html`), lazy Shiki grammar chunks, JS/CSS bundles, and client-side routes.
- **Inputs:** URL path outside `/api/v1`.
- **Behavior:**
  - Serves the matching file from `dist/ui/` (or embedded assets in the standalone binary) with appropriate `Content-Type` and `Cache-Control: no-cache`.
  - For extensionless paths that match no asset, falls back to `index.html` (SPA routing).
  - Never serves paths containing traversal segments (`..`), backslashes, null bytes, or malformed percent-encoding.
- **Response (`200 OK`):** Raw asset bytes (or `index.html`).
- **Errors:** `404 not-found` for missing files with extensions, traversal attempts, non-`GET`/`HEAD` methods, or unknown `/api/v1/*` routes.

---

## 5. Health & Control API

Authenticated with `Authorization: Bearer <token>`. Any `Origin` header is rejected (`403`).

### `GET /api/v1/health`

- **Caller & why:** `lcr` CLI (`findRunningServer` / `probeServer` on every `server start`, `server stop`, and `agent *` command) to prove the server in `server.json` is alive and serves the expected Workspace (PID checks alone are vulnerable to PID reuse).
- **Inputs:** None.
- **Response (`200 OK` — `HealthResponse`):**
  - **`workspace`** (`string`) — Canonical path of the Workspace served by this server.
  - **`version`** (`string`) — `lcr` version string of the running server.
  - **`pid`** (`number`) — Process id of the running server.
- **Errors:** Global auth/security errors only.

### `POST /api/v1/control/shutdown`

- **Caller & why:** `lcr server stop` to cleanly stop the Workspace's server over HTTP (cross-platform, avoiding raw signals).
- **Inputs:** None.
- **Behavior:** Deletes `<data>/server.json` and records `lastStoppedAt` in `<data>/workspace.json` before responding, then closes the HTTP server, EventBus, Watcher, and Store in the background.
- **Response (`200 OK`):**
  - **`ok`** (`true`) — Confirms shutdown has been initiated.
- **Errors:** `500 internal` if recording the stop fails.

---

## 6. Reviewer (UI) API (`/api/v1/ui/*`)

Authenticated with cookie `lcr_<port>`. Non-`GET` methods require `Origin: http://<Host>`.

### 6.1 State & Diff Reads

#### `GET /api/v1/ui/state`

- **Caller & why:** Browser UI on initial load and whenever SSE delivers `review-changed`, `thread-changed`, or `drafts-changed`, to keep the Thread panel, Drafts, Submit bar, and tab-title badge up to date without reloading the diff.
- **Inputs:** None.
- **Behavior:** Reads from SQLite only (no git sync).
- **Response (`200 OK` — `ReviewerStateResponse`):**
  - **`review`** (`object | null`) — Summary of the active Review, or `null` when no Review is active. When present:
    - **`id`** (`string`) — Internal ULID identifier of the Review.
    - **`baseSha`** (`string`) — Pinned Base commit or empty-tree SHA.
    - **`startedAt`** (`number`) — Timestamp when the Review started (Unix epoch ms).
    - **`completedAt`** (`number | null`) — Timestamp when completed (Unix epoch ms), or `null` while active.
  - **`threads`** ([`ThreadDto`](#threaddto)[]) — All Threads in the active Review (including Reviewer Drafts); `[]` when no Review is active.
  - **`waitingOnReviewer`** (`number`) — Count of Open Threads currently waiting on the Reviewer; `0` when no Review is active.
- **Errors:** Global auth/security errors only.

#### `GET /api/v1/ui/diff`

- **Caller & why:** Browser UI on initial load and when the Reviewer clicks **Reload**, to fetch a consistent snapshot diff and relocated Line Thread positions.
- **Inputs:** None.
- **Behavior:**
  - Runs a serialized VCS sync against the active Review's pinned Base (or current `HEAD` / empty tree if no Review is active), creating a frozen snapshot tree in the private object directory.
  - Relocates all Line Thread anchors of the active Review against that snapshot tree and persists updated `cur_*` and `outdated` columns in one transaction (skipped if `untrackedOverflow` is `true`). Publishes no SSE events.
- **Response (`200 OK` — `DiffResponse`):**
  - **`base`** (`string`) — Base commit or empty-tree SHA used for this diff.
  - **`snapshot`** (`string`) — Frozen snapshot tree SHA representing the working tree at sync time, or `""` when `untrackedOverflow` is `true`.
  - **`diff`** (`object`) — Outcome of diffing `snapshot` against `base`, discriminated by `kind`:
    - **`kind`** (`"ok" | "base-missing"`) — `"ok"` when the Base tree exists; `"base-missing"` when the pinned Base commit was pruned from git (e.g. by `git gc`).
    - **`files`** (`object[]`, only when `kind` is `"ok"`) — Parsed unified diff entries (`FileDiff`), one per changed file:
      - **`path`** (`string`) — Current workspace-relative path (or Base path for `"deleted"` files).
      - **`oldPath`** (`string`, optional) — Prior Base-side path; present only when `status` is `"renamed"`.
      - **`status`** (`"added" | "deleted" | "modified" | "renamed" | "submodule" | "symlink"`) — High-level change classification.
      - **`reviewable`** (`object`) — Reviewability classification, discriminated by `kind`:
        - **`kind`** (`"ok" | "binary" | "collapsed"`) — `"ok"` (text diff with hunks included), `"binary"` (binary or invalid UTF-8; hunks omitted), or `"collapsed"` (collapsed by default; hunks omitted until loaded via [`GET /api/v1/ui/diff/file`](#get-apiv1uidifffile)).
        - **`reason`** (`"large" | "generated" | "lockfile"`, only when `kind` is `"collapsed"`) — Why the file was collapsed (`> 1 MiB` / `20k` lines, generated artifact pattern, or lockfile basename).
      - **`submodule`** (`object`, optional) — Present only when `status` is `"submodule"`:
        - **`oldSha`** (`string | null`) — Base submodule commit SHA, or `null` if newly added.
        - **`newSha`** (`string | null`) — Snapshot submodule commit SHA, or `null` if deleted.
        - **`summary`** (`string`) — Short human-readable summary (e.g. `"Subproject a1b2c3d→e4f5a6b"`).
      - **`hunks`** ([`Hunk`](#hunk)[]) — Parsed unified diff hunks (empty for pure renames, mode-only changes, empty, collapsed, or binary files).
  - **`conflicts`** (`string[]`) — Workspace-relative paths with unmerged index entries (merge/rebase conflicts).
  - **`untrackedOverflow`** (`boolean`) — `true` when untracked non-ignored files exceed 5,000 and sync stopped before staging (existing Thread positions are preserved).
  - **`positions`** (`Record<string, object>`) — Relocated Line Thread positions keyed by stringified Thread id, each containing:
    - **`path`** (`string`) — Relocated workspace-relative file path.
    - **`start`** (`number`) — Relocated 1-based inclusive start line number.
    - **`end`** (`number`) — Relocated 1-based inclusive end line number.
    - **`outdated`** (`boolean`) — `true` if the anchor could not be located on this sync.
- **Errors:** Global auth/security errors only.

#### `GET /api/v1/ui/diff/file`

- **Caller & why:** Browser UI when the Reviewer clicks **Load anyway** on a file that [`GET /api/v1/ui/diff`](#get-apiv1uidiff) returned with `reviewable.kind === "collapsed"` (large > 1 MiB / 20k lines, generated, or lockfile).
- **Inputs (query parameters):**
  - **`snapshot`** (`string`, required) — Snapshot tree SHA from [`GET /api/v1/ui/diff`](#get-apiv1uidiff).
  - **`path`** (`string`, required) — Workspace-relative file path.
- **Behavior:** Diffs `path` between the active Base and the frozen `snapshot` (using cached rename mapping when applicable) without collapsing.
- **Response (`200 OK` — `DiffFileResponse`):**
  - **`path`** (`string`) — Workspace-relative path of the loaded file.
  - **`reviewable`** (`object`) — Resolved reviewability:
    - **`kind`** (`"ok" | "binary"`) — `"ok"` when text hunks loaded, or `"binary"` if the file is binary or invalid UTF-8.
  - **`hunks`** ([`Hunk`](#hunk)[]) — Parsed unified diff hunks for the file against Base (empty if `reviewable.kind` is `"binary"`).
- **Errors:**
  - `400 invalid-request`: Missing or empty `snapshot` or `path`.
  - `404 not-found`: File not found in the snapshot diff (or invalid path).
  - `409 base-missing`: Active Base no longer exists in git.

#### `GET /api/v1/ui/file`

- **Caller & why:** Browser UI when viewing an unchanged file, expanding collapsed diff context, or clicking **Load anyway** on a large file.
- **Inputs (query parameters):**
  - **`snapshot`** (`string`, required) — Snapshot tree SHA from [`GET /api/v1/ui/diff`](#get-apiv1uidiff).
  - **`path`** (`string`, required) — Workspace-relative file path.
  - **`side`** (`"base" | "work"`, required) — Tree to read from (`"base"` reads from the active Review's pinned Base or current `HEAD`; `"work"` reads from `snapshot`).
  - **`force`** (`boolean`, optional: `"1"`, `"true"`, `"0"`, `"false"`) — When `true`, bypasses the 1 MiB / 20k-line limit.
- **Behavior:** Reads blobs strictly from git trees via `git cat-file` — never from disk. Ignored files (e.g. `.env`), absolute paths, and `..` traversal paths cannot be read; symlinks return their target text without being followed.
- **Response (`200 OK` — `FileContent`; `"missing"` is translated to `404 not-found`):**
  - **`kind`** (`"text" | "binary" | "too-large"`) — Content classification:
    - `"text"`: Valid UTF-8 text without NUL bytes; includes **`text`**.
    - `"binary"`: Blob contains NUL bytes or invalid UTF-8.
    - `"too-large"`: Blob exceeds 1 MiB or 20,000 lines and `force` was not set.
  - **`text`** (`string`, only when `kind` is `"text"`) — Full UTF-8 contents of the file blob (or symlink target text).
- **Errors:**
  - `400 invalid-request`: Invalid or missing query parameters.
  - `404 not-found`: Path does not exist as a blob in the requested tree, or path is invalid.

#### `GET /api/v1/ui/tree`

- **Caller & why:** Browser UI for the full-tree file sidebar toggle and the fuzzy finder, scoped to the loaded diff's snapshot.
- **Inputs (query parameters):**
  - **`snapshot`** (`string`, required) — Snapshot tree SHA from [`GET /api/v1/ui/diff`](#get-apiv1uidiff).
- **Behavior:** Lists all tracked and untracked non-ignored files in `snapshot` via `git ls-tree -r`.
- **Response (`200 OK` — `TreeResponse`):**
  - **`snapshot`** (`string`) — Snapshot tree SHA whose file list is returned.
  - **`files`** (`string[]`) — Sorted workspace-relative paths of all tracked and untracked non-ignored files in `snapshot`.
- **Errors:**
  - `400 invalid-request`: Missing or empty `snapshot`.
  - `404 not-found`: Snapshot tree does not exist.

---

### 6.2 Thread & Comment Drafting

#### `POST /api/v1/ui/threads`

- **Caller & why:** Browser UI when the Reviewer opens a new Line Thread or Workspace Thread.
- **Inputs (JSON body, discriminated by `kind`):**
  - **`kind`** (`"workspace" | "line"`, required) — Type of Thread to create.
  - **`body`** (`string`, required, non-empty) — Markdown body of the opening Draft Comment.
  - **`base`** (`string`, optional for `"workspace"`, required for `"line"`) — Base SHA of the loaded diff; pinned if this Thread starts a new Review (defaults to current `HEAD` for Workspace Threads when omitted).
  - Additional fields required when **`kind`** is `"line"`:
    - **`path`** (`string`) — Workspace-relative file path shown in the loaded diff.
    - **`basePath`** (`string | null`, optional) — File path in Base (from rename map), or `null` for brand-new files.
    - **`side`** (`"base" | "work"`) — Diff side where the Reviewer clicked.
    - **`start`** (`number`) — Original 1-based inclusive start line number.
    - **`end`** (`number`) — Original 1-based inclusive end line number (`end >= start`).
    - **`snapshot`** (`string[]`, non-empty) — Exact anchored lines captured from the loaded diff.
    - **`contextBefore`** (`string[]`) — Up to 3 lines immediately preceding the anchor.
    - **`contextAfter`** (`string[]`) — Up to 3 lines immediately following the anchor.
- **Behavior:**
  - If no Review is active, starts one and pins `base` (or current `HEAD`).
  - Creates the Thread (assigned the next Workspace-wide integer id) and its opening Draft Comment in one transaction.
  - For Line Threads, immediately runs a serialized sync to compute `curPath`, `curStart..curEnd`, and `outdated` against the current working tree (the UI still renders the Thread at its original `start..end` until Reload).
  - Publishes `review-changed` (if a Review started), `thread-changed { id }`, and `drafts-changed`.
- **Response (`201 Created`):** [`ThreadDto`](#threaddto) — The newly created Workspace or Line Thread including its opening Draft Comment.
- **Errors:**
  - `400 invalid-request`: Malformed JSON or schema failure (including `end < start`).
  - `409 base-missing`: Starting a new Review with a `base` SHA that no longer exists in git.

#### `POST /api/v1/ui/threads/:id/comments`

- **Caller & why:** Browser UI when the Reviewer writes a Draft reply on an existing Thread.
- **Inputs:**
  - **`id`** (`number`, path param) — Positive integer Thread id.
  - **`body`** (`string`, JSON body, non-empty) — Markdown body of the Draft reply Comment.
- **Behavior:** Inserts a Reviewer Comment with `state: "draft"` in the active Review. Publishes `thread-changed { id }` and `drafts-changed`.
- **Response (`201 Created`):** [`CommentDto`](#commentdto) — The newly created Draft Comment.
- **Errors:**
  - `400 invalid-request`: Non-positive-integer `:id` or invalid body.
  - `404 not-found`: No active Review, or Thread `:id` is not in the active Review.

#### `PATCH /api/v1/ui/comments/:id`

- **Caller & why:** Browser UI when the Reviewer edits an unsubmitted Draft Comment.
- **Inputs:**
  - **`id`** (`string`, path param) — Comment ULID.
  - **`body`** (`string`, JSON body, non-empty) — Replacement Markdown body.
- **Behavior:** Updates the Comment's `body` and `updatedAt`. Publishes `thread-changed { id: threadId }` and `drafts-changed`.
- **Response (`200 OK`):** [`CommentDto`](#commentdto) — The updated Draft Comment.
- **Errors:**
  - `400 invalid-request`: Invalid body.
  - `404 not-found`: Comment `:id` does not exist.
  - `409 invalid-state`: Comment is already submitted or belongs to a Completed Review.

#### `DELETE /api/v1/ui/comments/:id`

- **Caller & why:** Browser UI when the Reviewer deletes an unsubmitted Draft Comment.
- **Inputs:**
  - **`id`** (`string`, path param) — Comment ULID.
- **Behavior:**
  - Evaluates lifecycle deletion rules atomically:
    - `delete-comment`: Removes only the Draft Comment.
    - `delete-thread`: If this was the sole Comment on a never-submitted Thread, deletes the Thread too.
    - `discard-review`: If this was the sole Draft in a never-submitted Review, deletes the Review and unpins Base.
  - Publishes `review-changed` (on `discard-review`) or `thread-changed { id: threadId }`, plus `drafts-changed`.
- **Response (`200 OK` — `DeleteCommentResponse`):**
  - **`action`** (`"delete-comment" | "delete-thread" | "discard-review"`) — Deletion scope applied by the lifecycle rules.
  - **`threadId`** (`number`) — Workspace-wide numeric id of the Thread that owned the deleted Comment.
- **Errors:**
  - `404 not-found`: Comment `:id` does not exist.
  - `409 invalid-state`: Comment is already submitted or belongs to a Completed Review.

---

### 6.3 Pending Status (Drafted Resolve / Reopen)

#### `PUT /api/v1/ui/threads/:id/pending-status`

- **Caller & why:** Browser UI when the Reviewer clicks Resolve or Reopen on a Thread (Reviewer status changes are Drafts that take effect on Submit).
- **Inputs:**
  - **`id`** (`number`, path param) — Positive integer Thread id.
  - **`change`** (`"resolve" | "reopen"`, JSON body) — Drafted status transition to apply on Submit.
- **Behavior:** Sets `pendingStatus` on the Thread (at most one pending status per Thread; invisible to Authors). Publishes `thread-changed { id }` and `drafts-changed`.
- **Response (`200 OK`):** [`ThreadDto`](#threaddto) — The updated Thread with `pendingStatus` set.
- **Errors:**
  - `400 invalid-request`: Invalid `:id` or body.
  - `404 not-found`: No active Review, or Thread `:id` is not in the active Review.
  - `409 invalid-state`: Thread has never been submitted, or is already in the target state (`resolve` on a Resolved Thread, `reopen` on an Open Thread).

#### `DELETE /api/v1/ui/threads/:id/pending-status`

- **Caller & why:** Browser UI when the Reviewer clicks **Undo** on a drafted Resolve or Reopen.
- **Inputs:**
  - **`id`** (`number`, path param) — Positive integer Thread id.
- **Behavior:** Clears `pendingStatus` to `null` (idempotent if already `null`). Publishes `thread-changed { id }` and `drafts-changed` if a pending status was actually cleared.
- **Response (`200 OK`):** [`ThreadDto`](#threaddto) — The updated Thread with `pendingStatus: null`.
- **Errors:**
  - `400 invalid-request`: Invalid `:id`.
  - `404 not-found`: No active Review, or Thread `:id` is not in the active Review.

---

### 6.4 Submission & Review Lifecycle

#### `POST /api/v1/ui/submit`

- **Caller & why:** Browser UI when the Reviewer clicks **Submit** to send all Draft Comments and pending status changes to the Author as one atomic batch.
- **Inputs:** None.
- **Behavior:**
  - In a single transaction:
    - Creates a Submission record and transitions all Draft Comments in the active Review to `state: "submitted"`.
    - Applies pending status changes; if a Thread is already in the target state (e.g. Author resolved first), skips it and preserves the original resolver/timestamp.
    - A Reviewer Comment submitted on a Resolved Thread automatically reopens it unless a pending `resolve` is also present on that Thread (in which case `resolve` wins and the Comment acts as the closing Comment).
  - Publishes `thread-changed { id }` for each affected Thread and `drafts-changed`.
- **Response (`200 OK` — `SubmitResponse`):**
  - **`submissionId`** (`string`) — Internal ULID of the committed Submission batch.
  - **`submitted`** (`number`) — Number of Draft Comments transitioned to `"submitted"`.
  - **`statusChanges`** (`object`) — Summary of pending status transitions:
    - **`applied`** (`number`) — Pending status changes that changed Thread status on Submit.
    - **`skipped`** (`number`) — Pending status changes skipped because the target state already held.
- **Errors:**
  - `409 invalid-state`: No active Review, or there are no Draft Comments and no pending status changes to submit.

#### `POST /api/v1/ui/review/complete`

- **Caller & why:** Browser UI when the Reviewer clicks **Complete Review** to end the active Review and archive it as read-only history.
- **Inputs (JSON body):**
  - **`confirm`** (`boolean`, required) — Must be `true` to complete a Review that still has Open Threads.
- **Behavior:**
  - If Open Threads remain and `confirm` is `false`, aborts with `409 open-threads` so the UI can show a confirmation dialog listing Open Thread ids and unsubmitted Draft count.
  - Otherwise sets `completedAt` on the active Review. Unsubmitted Drafts remain stored as Drafts inside the Completed Review.
  - Publishes `review-changed` and `drafts-changed`.
- **Response (`200 OK` — `CompleteReviewResponse`):**
  - **`reviewId`** (`string`) — Internal ULID of the Completed Review.
  - **`completedAt`** (`number`) — Timestamp recorded as `completedAt` (Unix epoch ms).
- **Errors:**
  - `400 invalid-request`: Missing or non-boolean `confirm`.
  - `409 invalid-state`: No active Review.
  - `409 open-threads`: Open Threads remain and `confirm` is `false`. Error body includes `openThreadIds` (`number[]`) and `draftCount` (`number`).

---

### 6.5 Live Updates (SSE)

#### `GET /api/v1/ui/events`

- **Caller & why:** Browser UI (`EventSource` in `useUiEvents`) to receive live invalidation hints when the Reviewer, an Author, or the filesystem Watcher makes a change.
- **Inputs:** None.
- **Behavior:** Opens a `text/event-stream` response, immediately flushes `: connected\n\n`, and streams every event published on the in-process `EventBus` until the client disconnects or the server shuts down. Events carry at most a Thread id; REST endpoints remain the sole source of truth.
- **Response (`200 OK` — `text/event-stream` of `UiEvent` frames):**
  Each SSE frame uses `event: <type>` and `data: <JSON>`, where the JSON payload is:
  - **`type`** (`"disk-changed" | "review-changed" | "thread-changed" | "drafts-changed"`) — Invalidation event kind:
    - `"disk-changed"`: Watcher detected a filesystem or git metadata change; UI shows the **Reload** banner (never auto-invalidates queries).
    - `"review-changed"`: Active Review started, was discarded, or completed; UI invalidates [`GET /api/v1/ui/state`](#get-apiv1uistate).
    - `"thread-changed"`: A specific Thread was created, updated, or deleted; includes **`id`**; UI invalidates [`GET /api/v1/ui/state`](#get-apiv1uistate).
    - `"drafts-changed"`: Reviewer Draft state changed (created, edited, deleted, or submitted); UI invalidates [`GET /api/v1/ui/state`](#get-apiv1uistate).
  - **`id`** (`number`, only when `type` is `"thread-changed"`) — Workspace-wide numeric sequence id of the changed Thread.
- **Errors:** Global auth/security errors only.

---

## 7. Author (Agent) API (`/api/v1/agent/*`)

Authenticated with `Authorization: Bearer <token>`. Any `Origin` header is rejected (`403`).

Author routes never expose Reviewer Drafts, never expose `pendingStatus`, and have no Thread creation, Submit, or Complete Review operations. To an Author, a never-submitted Draft Thread behaves identically to a nonexistent Thread (`404 not-found`).

### `GET /api/v1/agent/pending`

- **Caller & why:** Coding agent via `lcr agent pending [--json]` to fetch its current to-do list (all Open submitted Threads waiting on the Author) in one non-blocking call.
- **Inputs:** None.
- **Behavior:** If an active Review exists, runs a serialized sync and relocates Line Thread anchors so returned line ranges and code excerpts match the current working tree on disk without requiring a browser Reload.
- **Response (`200 OK` — `AuthorPendingResponse`, discriminated by `kind`):**
  - **`kind`** (`"items" | "empty"`) — Whether one or more Open submitted Threads are waiting on the Author.
  - **`threads`** ([`AuthorThread`](#authorthread)[], only when `kind` is `"items"`) — Open submitted Threads currently waiting on the Author, with relocated code excerpts.
  - **`reason`** (`"no-active-review" | "nothing-submitted" | "all-resolved" | "all-waiting-on-reviewer"`, only when `kind` is `"empty"`) — Reason why the Author's to-do list is empty.
- **Errors:** Global auth/security errors only.

### `GET /api/v1/agent/threads/:id`

- **Caller & why:** Coding agent via `lcr agent show <id> [--json]` to inspect a single Thread in full (including Resolved Threads or Threads waiting on the Reviewer).
- **Inputs:**
  - **`id`** (`number`, path param) — Positive integer Thread id.
- **Behavior:** Verifies the Thread is visible to Authors and runs a serialized sync to relocate anchors and populate the code excerpt.
- **Response (`200 OK`):** [`AuthorThread`](#authorthread) — Full Author view of the requested Thread.
- **Errors:**
  - `400 invalid-request`: Non-positive-integer `:id`.
  - `404 not-found`: Thread does not exist or has never been submitted.
  - `410 thread-in-completed-review`: Thread belongs to a Completed Review.

### `POST /api/v1/agent/threads/:id/comments`

- **Caller & why:** Coding agent via `lcr agent comment <id> <markdown>` to reply to a Thread (e.g. ask a clarifying question or explain a trade-off without resolving).
- **Inputs:**
  - **`id`** (`number`, path param) — Positive integer Thread id.
  - **`X-Lcr-Agent`** (`string`, header, optional) — Author label, defaults to `"agent"`.
  - **`body`** (`string`, JSON body, non-empty) — Markdown body of the reply Comment.
- **Behavior:** Immediately commits a Comment with `role: "author"`, `state: "submitted"`, `submissionId: null`, and `label` set to the resolved agent label. Posting on a Resolved Thread leaves it Resolved. Publishes `thread-changed { id }`.
- **Response (`201 Created`):** [`CommentDto`](#commentdto) — The newly committed Author Comment.
- **Errors:**
  - `400 invalid-request`: Invalid `:id`, invalid `X-Lcr-Agent` header, or invalid body.
  - `404 not-found`: Thread does not exist or has never been submitted.
  - `410 thread-in-completed-review`: Thread belongs to a Completed Review.

### `POST /api/v1/agent/threads/:id/resolve`

- **Caller & why:** Coding agent via `lcr agent resolve <id> [-m <markdown>]` to mark a Thread as Resolved immediately, optionally attaching a closing Comment.
- **Inputs:**
  - **`id`** (`number`, path param) — Positive integer Thread id.
  - **`X-Lcr-Agent`** (`string`, header, optional) — Author label recorded as resolver and Comment author, defaults to `"agent"`.
  - **`body`** (`string`, JSON body, optional, non-empty if present; empty request body is treated as `{}`) — Optional Markdown closing Comment.
- **Behavior:**
  - Atomically transitions the Thread to `status: "resolved"` (if currently Open) and posts the optional Comment (even if the Thread was already Resolved).
  - Idempotent: if already Resolved, succeeds with `changed: false` and preserves the original resolver/timestamp.
  - Publishes `thread-changed { id }` if status changed or a Comment was posted.
  - For Line Threads, runs a serialized sync to populate the returned code excerpt.
- **Response (`200 OK` — `AuthorStatusResponse`):**
  - **`thread`** ([`AuthorThread`](#authorthread)) — Resulting Thread state after the operation.
  - **`changed`** (`boolean`) — `true` if the Thread status transitioned to Resolved; `false` if it was already Resolved.
- **Errors:**
  - `400 invalid-request`: Invalid `:id`, invalid `X-Lcr-Agent` header, or invalid body (e.g. empty string `body`).
  - `404 not-found`: Thread does not exist or has never been submitted.
  - `410 thread-in-completed-review`: Thread belongs to a Completed Review.

### `POST /api/v1/agent/threads/:id/reopen`

- **Caller & why:** Coding agent via `lcr agent reopen <id> [-m <markdown>]` to reopen a Resolved Thread immediately, optionally attaching a Comment explaining why.
- **Inputs:**
  - **`id`** (`number`, path param) — Positive integer Thread id.
  - **`X-Lcr-Agent`** (`string`, header, optional) — Author label recorded on the optional Comment, defaults to `"agent"`.
  - **`body`** (`string`, JSON body, optional, non-empty if present; empty request body is treated as `{}`) — Optional Markdown reopening Comment.
- **Behavior:**
  - Atomically transitions the Thread to `status: "open"` (if currently Resolved) and posts the optional Comment (even if already Open).
  - Idempotent: if already Open, succeeds with `changed: false`.
  - Publishes `thread-changed { id }` if status changed or a Comment was posted.
  - For Line Threads, runs a serialized sync to populate the returned code excerpt.
- **Response (`200 OK` — `AuthorStatusResponse`):**
  - **`thread`** ([`AuthorThread`](#authorthread)) — Resulting Thread state after the operation.
  - **`changed`** (`boolean`) — `true` if the Thread status transitioned to Open; `false` if it was already Open.
- **Errors:**
  - `400 invalid-request`: Invalid `:id`, invalid `X-Lcr-Agent` header, or invalid body.
  - `404 not-found`: Thread does not exist or has never been submitted.
  - `410 thread-in-completed-review`: Thread belongs to a Completed Review.
