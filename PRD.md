# PRD: lcr — Local Code Review

| | |
|---|---|
| **Status** | Draft 2 |
| **Date** | 2026-11-28 |
| **Scope** | The MVP. What is deferred, and to which milestone, is listed in §4.2 and described in §14. |
| **Vocabulary** | [GLOSSARY.md](./GLOSSARY.md). Capitalised terms (Workspace, Review, Thread, …) are used exactly as defined there. |
| **Decisions** | [docs/adr/](./docs/adr/) |

## 1. Summary

lcr is a web UI that runs locally for reviewing a repository's uncommitted changes and iterating on them with a coding agent. A human Reviewer reads the diff in their browser and opens Threads on lines, ranges or the Workspace as a whole. They send their Drafts to the agent as a Submission. The agent (the Author) reads the Threads, replies, changes the code and resolves Threads, and all of that appears live in the UI. Everything runs on the user's machine: no cloud, no accounts, and no outbound network traffic from lcr itself.

lcr works with any agent. Agents talk to it through a local HTTP API, normally via the `lcr` CLI (which works with any agent that can run shell commands) or an MCP adapter (v1), and they learn the workflow from a single shipped Agent Skill.

## 2. Problem

Code is increasingly written by agents in a local working tree. Reviewing that work today means one of these:

- reading `git diff` in a terminal, with no way to attach feedback to a line;
- pushing to a hosted PR just to get review tooling, which is slow, leaves the machine, and forces commits;
- typing feedback into the agent's chat ("in the second function of foo.ts, rename…"), which loses the link to the code, gets mixed into one long message, and has no record of what was resolved.

Developers need GitHub-style line-anchored review on uncommitted local changes, with a feedback loop that is made for agents.

## 3. Goals

1. Review staged, unstaged and untracked changes in a browser without committing or pushing.
2. Attach feedback to precise locations (lines and ranges in any file) and to the change as a whole.
3. Give agents a simple, agent-agnostic way to receive feedback, reply, and report what they've resolved.
4. (v1) Make each iteration cheap to review: show what changed *since the last Submission*, and which Threads were newly resolved.
5. Keep all data on the machine, as a guarantee anyone can check.

## 4. Scope

### 4.1 Permanent non-goals

- **Modifying code or history.** lcr never stages, unstages, discards, commits, edits files, or applies suggestions ([ADR 0003](./docs/adr/0003-lcr-never-modifies-code-or-history.md)).
- **Hosted or multi-user collaboration.** There are no accounts, sharing, or remote access.
- **Integration with GitHub, GitLab or other forges.**
- **Controlling the agent's own network use.** lcr cannot stop an agent from sending code to its model provider.

### 4.2 Deferred from the MVP

| Feature | Requirements | Milestone | MVP instead |
|---|---|---|---|
| Since last Submission view, Newly resolved list, Viewed checkmarks, Submission snapshots | Goal 4, §7.7 (I1–I3), S6 | v1 | The Thread panel can be sorted by latest activity (U3) |
| Re-pinning the Base | R6 | v1 | The Base stays pinned until the Review is completed |
| Approximate anchor matching | T4 | v1 | Exact content match plus git renames; otherwise the Thread is Outdated (T5) |
| Open in editor links | U6 | v1 | Nothing |
| History view of Completed Reviews | R4, U7 | v1 | Completed Reviews are kept but cannot be browsed |
| Desktop notifications | U4 | v1 | The tab title counts Open Threads waiting on the Reviewer |
| MCP adapter (`lcr agent mcp`) | P5 | v1 | The `lcr agent` CLI |
| `lcr data` command | DS3 | v1 | Each data folder still records its Workspace path, so orphans can be found and removed by hand |
| Skill install for Antigravity and pi | A2 | v1 | Claude Code, Codex and opencode; other agents use `lcr skill print` (A3) |
| Agent Reviewers (reopen, create and Submit Threads from the agent API) | S4 | Future | The Reviewer is the human in the UI |
| `wait`, asynchronous agent notification, agent-specific hooks | P3 | Future | The agent runs `lcr agent pending` once, when asked |
| View filters (staged / unstaged / all, paths) | D2 | Future | Staged, unstaged and untracked changes are always shown together against the Base |
| Authors opening Threads | — | Future | Threads are created in the UI only |
| jj support | — | Future | git only |
| Suggested-change blocks in Comments | — | Future | Comments are Markdown only |

Deferring §7.7 removes the need for Submission snapshots, so DS2 is no longer under pressure in the MVP. The residual DS2 risk is noted in §7.11.

## 5. Participants

| Role | Who | Can |
|---|---|---|
| **Reviewer** | The human in the browser | Open Threads, write Drafts, Submit, comment, resolve, reopen, complete the Review |
| **Author** | Usually a coding agent using the CLI | Read its to-do list, comment, resolve, and change code outside lcr |

Role is implied by which API surface is called. The agent API (bearer token, used by the CLI and, from v1, the MCP adapter) always acts as the Author. It has no endpoints to create, reopen or Submit Threads, or to complete a Review. The UI API (cookie) always acts as the Reviewer. This keeps the roles apart; it is not a security boundary against a local process, which can read the token file (§8).

Agents identify themselves with a self-reported label (`--as <label>` or `LCR_AGENT`, default `agent`, for example `claude-code`). The label is shown in the UI but grants nothing. Several agents may work on one Review at once. The MVP does no locking or claiming of Threads.

## 6. Core user journey

1. The developer (or their agent) makes changes in a git repo.
2. The developer runs `lcr server start` anywhere in the repo. The server starts for the **Workspace** (the repo root) and the browser opens.
3. The UI shows the diff of the working tree against `HEAD`, including untracked files.
4. The developer opens Line Threads and Workspace Threads. Each one is saved as a **Draft**. The first Thread starts a **Review**, which pins the **Base** to the `HEAD` at that moment.
5. The developer clicks **Submit**. Their Drafts become visible to agents as one **Submission**.
6. The developer asks the agent to address the review. The agent runs `lcr agent pending` once, edits code, comments on Threads, and resolves the ones it has finished (ideally with a closing Comment).
7. The UI updates live: changes in the diff, new Comments, and resolved Threads. The tab title shows how many Open Threads are waiting on the developer.
8. The developer sees the agent's replies and resolutions live, replies, reopens or resolves Threads, and Submits again.
9. When satisfied, the developer clicks **Complete Review**. It becomes a read-only **Completed Review**.

## 7. Functional requirements

### 7.1 Workspace and server

- **W1.** A Workspace is the git top-level directory (worktree root) containing the directory where the command was run. Each linked git worktree is its own Workspace.
- **W2.** One server per Workspace, started with `lcr server start`. It runs in the foreground until `lcr server stop` or Ctrl-C, with no idle shutdown.
- **W3.** If a server is already running, `lcr server start` opens the browser to it and exits.
- **W4.** The server listens on a random free port, so several Workspaces can run at once.
- **W5.** Agent commands (`lcr agent …`) find the server by resolving the Workspace from their current directory and reading the server descriptor (port, token, pid) from that Workspace's data directory.
- **W6.** Agent commands never start a server. If none is running they fail immediately with a non-zero exit code and the hint `run "lcr server start" in this Workspace`.
- **W7.** Commands that need a Workspace exit with a clear error when run outside a git repo.
- **W8.** Bare `lcr` prints help, which mentions `lcr server start`. It does not start a server.

### 7.2 Review lifecycle

- **R1.** A Workspace has zero or one active Review.
- **R2.** A Review starts when a Reviewer creates the first Thread while no Review is active. Starting a Review pins the **Base** to the current `HEAD`, or to the empty tree in a repo with no commits.
- **R3.** Only the Reviewer, from the UI, can complete a Review. Completing it with Open Threads asks for confirmation and lists them.
- **R4.** A Completed Review is kept, read-only. Browsing it from a history view is v1 (U7).
- **R5.** Once a Review is completed, the Author's to-do list is empty until a new Review starts.
- **R6.** (v1) A Reviewer may **re-pin the Base** of the active Review (for example, after the Author commits). Re-pinning re-anchors every Line Thread (§7.4), flags any that can no longer be located as Outdated rather than dropping them, and is recorded in the Review's history. In the MVP the Base stays pinned until the Review is completed.

### 7.3 Diff

- **D1.** The main view is a single diff of the **working tree against the Base**. It always covers staged, unstaged and untracked changes together and honours `.gitignore`.
- **D2.** (Future) View filters (§14.2). The MVP has no staged or unstaged filter.
- **D3.** When no Review is active, the diff is against the current `HEAD`.
- **D4.** Unified and split layouts, syntax highlighting (bundled, so it works offline), expandable context, and git rename detection.
- **D5.** Binary files are listed as "changed, not reviewable". Lockfiles and recognised generated files are collapsed by default.
- **D6.** Detached HEAD, mid-rebase and mid-merge states need no special handling. Conflicted files show their conflict markers as content, with a warning banner.
- **D7.** The UI updates live as files change on disk, with no manual refresh.

### 7.4 Threads and anchoring

- **T1.** A Thread is either a **Line Thread** (attached to a line or line range) or a **Workspace Thread** (attached to the change as a whole). A Review may have any number of either.
- **T2.** A Line Thread may attach to any line of any file in the Workspace: deleted lines on the Base side, and added, context or unchanged lines on the working-tree side. Unchanged files use exactly the same anchoring as changed ones.
- **T3.** An anchor records the file path, the side, the line range, and a snapshot of the anchored lines plus a few lines of surrounding context.
- **T4.** When the file changes, lcr finds the anchor again by matching that content exactly. If it finds a match, the Thread moves. Renames detected by git carry the Thread to the new path. Approximate matching is v1.
- **T5.** If the anchor can't be found, the Thread is flagged **Outdated**. It stays visible at its last known position, shows its original snapshot, and keeps its status.
- **T6.** Comments are Markdown, with fenced code highlighted.

### 7.5 Drafts and Submission

- **S1.** Everything the Reviewer writes (new Threads, replies, and reopening a Thread by replying) is a **Draft** until Submitted. Drafts are visible only to the Reviewer.
- **S2.** Drafts are stored on the server and survive page reloads and server restarts. They can be edited or deleted until they are Submitted.
- **S3.** **Submit** sends all of the Reviewer's Drafts at once as one **Submission**.
- **S4.** (Future) Agent Reviewers. An agent Reviewer has no draft step: one API call creates its Threads and Comments and Submits them atomically.
- **S5.** Author Comments are posted immediately and appear in the UI live.
- **S6.** (v1) Each Submission records a **snapshot of the working tree** at that moment, which powers §7.7. How snapshots are stored is decided before v1 (§14.1).

### 7.6 Thread status

- **ST1.** A Thread is **Open** or **Resolved**.
- **ST2.** Any participant (Reviewer or Author) may resolve a Thread, with an optional closing Comment. The CLI help and the Agent Skill strongly encourage Authors to include one ("Renamed in `foo.ts:12`").
- **ST3.** The Reviewer reopens a Thread explicitly or by Submitting a new Comment on it. An explicit reopen counts as a Reviewer reply, so the Thread is then waiting on the Author (ST5).
- **ST4.** The UI shows who resolved each Thread and when.
- **ST5.** "Waiting on" is derived from the latest *submitted* Comment, not stored. An Open Thread whose latest submitted Comment is from the Reviewer is waiting on the Author. One whose latest submitted Comment is from an Author is waiting on the Reviewer. A Draft reply changes neither "waiting on" nor the U4 count.

### 7.7 Since last Submission (v1)

All of §7.7 is deferred to v1. In the MVP the Thread panel can be sorted by latest activity (U3).

- **I1.** (v1) A **Since last Submission** view shows the code diff between the latest Submission's snapshot and the current working tree, alongside the main view against the Base. The Reviewer can pick an earlier Submission to compare against.
- **I2.** (v1) This view lists the Comments posted since that Submission and a **Newly resolved** section of Threads resolved since then, each with who resolved it and its closing Comment.
- **I3.** (v1) Each file has a **Viewed** checkmark, which clears automatically when that file's content changes after it was marked.

### 7.8 UI

- **U1.** A file sidebar shows changed files by default and has a toggle for the full Workspace tree. Unchanged files that have Line Threads appear in a separate **Commented** group.
- **U2.** A "Go to file" fuzzy finder covers the whole Workspace and honours `.gitignore`.
- **U3.** A Thread panel lists every Thread, filterable by status, Outdated, and waiting-on. It can be sorted by latest activity.
- **U4.** The tab title shows the number of Open Threads waiting on the Reviewer. lcr has no other notifications. An optional desktop notification is v1.
- **U5.** Keyboard navigation covers next and previous file, hunk and Thread, starting a comment, Submit, and resolve.
- **U6.** (v1) Configurable **Open in editor** links (for example `vscode://file/…`, or a command built from `$EDITOR`).
- **U7.** (v1) A history view lists Completed Reviews (read-only).
- **U8.** The UI never offers any action that writes to the working tree or repository (§4.1, [ADR 0003](./docs/adr/0003-lcr-never-modifies-code-or-history.md)).

### 7.9 Agent protocol

The local HTTP/JSON API is the single source of truth for agents. The CLI and, from v1, the MCP adapter are thin wrappers around it ([ADR 0001](./docs/adr/0001-http-api-core-with-cli-and-mcp-adapters.md)). Agents always act as the Author (§5).

- **P1.** **To-do list.** The Author's to-do list is the active Review's Open Threads that are waiting on the Author (ST5).
- **P2.** **`pending` output.** For each to-do Thread: the Thread id; its anchor (`path:start-end` or `workspace`); the anchored code with surrounding context, or, for an Outdated Thread, an Outdated note and its original snapshot; and the full Comment history. The default output is plain text formatted for an LLM to read, and `--json` gives structured output. `pending` prints and exits immediately; it never blocks. When the list is empty it says why: no active Review, nothing Submitted yet, or every Open Thread is waiting on the Reviewer.
- **P3.** (Future) Blocking until there is work (`wait`), with asynchronous agent notification and agent-specific hooks (§14.2).
- **P4.** **Writes.** Agents can post a Comment and resolve, optionally with a closing Comment.
- **P5.** (v1) Everything the CLI can do is also exposed as MCP tools by `lcr agent mcp` (stdio), which talks to the same HTTP API.
- **P6.** When no Review is active, the to-do list is empty.

### 7.10 Agent onboarding

- **A1.** lcr ships **one Agent Skill** (`SKILL.md` in the shared Agent Skills format). It teaches the agent, explicitly, to:
  1. run `lcr agent pending` once, and only when the human asks; never sleep, poll or loop on it;
  2. address each Thread, then resolve it with a closing Comment, or comment and leave it Open;
  3. for an Outdated Thread, work from the snapshot in the output;
  4. when the list is empty, pass on the reason `pending` gives;
  5. when no server is running, tell the human to run `lcr server start` rather than starting anything itself.
- **A2.** `lcr skill install` detects which supported agents are installed and copies the skill into each one's skills directory. It installs user-wide by default; `--project` installs into the repo and `--agent <name>` limits it to one agent. Supported at launch: Claude Code, Codex and opencode. Antigravity and pi follow in v1. Each agent's skills paths are kept in a table in the code (see §13).
- **A3.** `lcr skill print` prints the same content as the Agent Skill (A1), to paste into `AGENTS.md`, `CLAUDE.md` or similar, for agents without skill support.

### 7.11 Data storage

- **DS1.** Review data is stored per Workspace under the per-user data directory: `$XDG_DATA_HOME/lcr/workspaces/<hash-of-canonical-path>/`, falling back to `~/.local/share` on Linux and `~/Library/Application Support` on macOS ([ADR 0002](./docs/adr/0002-review-data-in-per-user-data-dir.md)).
- **DS2.** lcr writes nothing into the working tree or the VCS metadata directory.
- **DS3.** Each data folder records the path of the Workspace it belongs to ([ADR 0002](./docs/adr/0002-review-data-in-per-user-data-dir.md)). The `lcr data` command, which lists orphaned folders (whose Workspace path no longer exists), re-attaches a folder to a moved Workspace, and deletes data, is v1.
- **DS4.** The data directory is readable and writable only by the user (`0700`, with the token file at `0600`).

Residual DS2 risk: the Base is pinned by SHA, with no ref, so after an amend or reset `git gc` could prune it. If the Base is missing, D1 must fail cleanly with a banner.

## 8. Security and privacy

- **SEC1.** The server binds to `127.0.0.1` only.
- **SEC2.** Each launch generates a random token, and every API request must carry it. The browser gets it from the launch URL, swaps it for an `HttpOnly; SameSite=Strict` cookie, and strips it from the address bar. Agents read it from the token file in the data directory and send it as a bearer token.
- **SEC3.** `Host` and `Origin` headers are checked, which blocks DNS-rebinding and cross-site requests. No CORS is allowed.
- **SEC4.** lcr makes **zero outbound network calls at runtime**: no CDN assets, telemetry, analytics, update checks or crash reporting. All UI assets are bundled. This can be verified by running with networking disabled.
- **SEC5.** The threat this protects against is any other web page in the user's browser reading their code, or injecting Comments that an agent would treat as instructions.

## 9. CLI surface (draft)

| Command | Purpose | Milestone |
|---|---|---|
| `lcr` | Print help and mention `lcr server start`. Never starts a server | MVP |
| `lcr server start` | Start the server for this Workspace and open the browser, or open the browser to a running one | MVP |
| `lcr server stop` | Stop this Workspace's server | MVP |
| `lcr agent pending [--json]` | Print the Author's to-do list and exit; if it is empty, say why | MVP |
| `lcr agent show <thread-id> [--json]` | Print one Thread in full | MVP |
| `lcr agent comment <thread-id> [<markdown> \| -]` | Post a Comment (text from the argument or stdin) | MVP |
| `lcr agent resolve <thread-id> [-m <markdown>]` | Resolve, optionally with a closing Comment | MVP |
| `lcr agent mcp` | Run the MCP adapter over stdio | v1 |
| `lcr skill install [--project] [--agent <name>]` | Install the Agent Skill | MVP |
| `lcr skill print` | Print the Agent Skill as Markdown (A1 and A3 are the same content) | MVP |
| `lcr data list\|reattach\|rm` | Manage stored data and orphaned folders | v1 |

Options: `--as <label>` / `LCR_AGENT` (default `agent`) applies to `lcr agent *`. There is no `--role`: agent commands always act as the Author (§5). Waiting for work (P3) and reopening or Submitting from the agent API (S4) are Future.

## 10. Technology and distribution

- TypeScript, built with **Bun**. Published to npm, so users can run it with `npx`/`npm i -g` or `bunx`/`bun add -g`. Because users may run it under either Node or Bun, the published runtime must not depend on Bun-only APIs without a Node fallback.
- VCS access sits behind an interface designed with jj's model in mind (see §14). The MVP has a git implementation only.
- Supported platforms: Linux and macOS. Windows is best-effort in the MVP.

## 11. Non-functional requirements (targets)

- **Responsiveness:** on-disk changes appear in the UI within about 1 s.
- **Scale:** stays usable on diffs of thousands of changed lines and hundreds of files (diff rendering is virtualised).
- **Durability:** no Draft or Comment is lost when the server crashes or restarts.
- **Agent ergonomics:** every `lcr agent` command returns, or fails with a useful hint, within a few seconds. None blocks.

## 12. Success criteria

- A developer can go from `lcr server start` to a first Submission in under a minute on a fresh repo.
- An agent with nothing but the Agent Skill (or `lcr skill print`), when asked, runs `lcr agent pending` once, addresses the Threads, comments and resolves, across at least two Submissions, with no lcr-specific integration code. This is checked against Claude Code, Codex and opencode.
- Running with networking disabled has no effect on functionality.

## 13. Open questions

1. **npm package name.** `lcr` is probably taken on npm, so a scoped or alternative package name is needed. The binary stays `lcr`.
2. **Skills directories per agent.** The shared Agent Skills format is consistent, but install paths differ and have changed over time. A shared project path, `.agents/skills/`, is emerging, while Claude Code uses `.claude/skills/` and `~/.claude/skills/`. The paths for the three launch agents (Claude Code, Codex and opencode) need checking against their official docs before launch, especially Codex and opencode.
3. **Snapshot storage.** Moved to §14.1: it must be decided before v1.
4. **Can Authors open Threads?** Closed: not in the MVP; Threads are created in the UI only. Revisited as Future work (§14.2).

## 14. Later milestones

### 14.1 v1

- **Since last Submission** (Goal 4, §7.7, S6): the Since last Submission view, the Newly resolved list, Viewed checkmarks, and the Submission snapshots that power them.
  - **Decision required before v1: snapshot storage.** Per DS2, Submission snapshots can't use refs in `.git/`. The options are storing file contents in lcr's data directory or writing unreferenced git objects. Writing objects arguably breaks DS2, and git may garbage-collect them.
- Re-pinning the Base (R6).
- Approximate anchor matching (T4).
- Open in editor links (U6).
- A read-only history view of Completed Reviews (U7).
- An optional browser desktop notification (Notification API, permission requested on first use) when new Author activity arrives (U4). Browser-only, with nothing external.
- The MCP adapter, `lcr agent mcp` (P5).
- The `lcr data list|reattach|rm` command (DS3).
- Skill install for Antigravity and pi (A2), once their skills paths are checked (§13).

### 14.2 Future

- **jj support.** Workspace = jj workspace root. The working-copy commit `@` takes the place of the working tree, and the Base is a revision (by default `@-`, pinned at Review start).
- **Suggested-change blocks** in Comments, delivered to Authors as structured data.
- **Agent Reviewers** (S4). An agent Reviewer's to-do list would be the Open Threads it opened that are waiting on the Reviewer. It would also need to reopen Threads, and to create and Submit Threads atomically, which the agent API does not offer in the MVP.
- **Authors opening Threads**, for example a Workspace Thread saying "I also refactored X, please look". In the MVP Threads are created in the UI only.
- **Agent notification** (P3): `wait`, which blocks until the to-do list has work; asynchronous notification of agents; and agent-specific hooks (for example, a Claude Code Stop hook that runs `lcr agent pending`).
- Coordination between multiple Authors (claiming Threads).
- **View filters:** staged / unstaged / all, and path filters, remembered per directory. Design note: "staged only" compares the index with `HEAD`, which is ill-defined once the Base ≠ `HEAD`.
