# PRD: lcr — Local Code Review

| | |
|---|---|
| **Status** | Draft 3 |
| **Date** | 2026-11-28 |
| **Scope** | The MVP. §1–§13 describe only what the MVP builds. Everything planned for later is in §14. |
| **Vocabulary** | [GLOSSARY.md](../../GLOSSARY.md). Capitalised terms (Workspace, Review, Thread, …) are used exactly as defined there. |
| **Decisions** | [docs/adr/](../adr/) |
| **Technical design** | [DESIGN.md](./DESIGN.md) |

## 1. Summary

lcr is a web UI that runs locally for reviewing a repository's uncommitted changes and iterating on them with a coding agent. A human Reviewer reads the diff in their browser and opens Threads on lines, ranges or the Workspace as a whole. They send their Drafts to the agent as a Submission. The agent (the Author) reads the Threads, replies, changes the code and resolves Threads. Replies and resolutions appear live in the UI, and one click on Reload brings in the code changes. Everything runs on the user's machine: no cloud, no accounts, and no outbound network traffic from lcr itself.

lcr works with any agent. Agents talk to it through a local HTTP API via the `lcr` CLI, which works with any agent that can run shell commands, and they learn the workflow from a single shipped Agent Skill.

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
4. Keep all data on the machine, as a guarantee anyone can check.

## 4. Non-goals

These are permanent, not deferred:

- **Modifying code or history.** lcr never stages, unstages, discards, commits, edits files, or applies suggestions ([ADR 0003](../adr/0003-lcr-never-modifies-code-or-history.md)).
- **Hosted or multi-user collaboration.** There are no accounts, sharing, or remote access.
- **Integration with GitHub, GitLab or other forges.**
- **Controlling the agent's own network use.** lcr cannot stop an agent from sending code to its model provider.

## 5. Participants

| Role | Who | Can |
|---|---|---|
| **Reviewer** | The human in the browser | Open Threads, write Drafts, Submit, comment, resolve, reopen, complete the Review |
| **Author** | Usually a coding agent using the CLI | Read its to-do list, comment, resolve, reopen, and change code outside lcr |

Role is implied by which API surface is called. The agent API (bearer token, used by the CLI) always acts as the Author. It has no endpoints to create or Submit Threads, or to complete a Review, and it has no Drafts. The UI API (cookie) always acts as the Reviewer. This keeps the roles apart; it is not a security boundary against a local process, which can read the token file (§8).

Agents identify themselves with a self-reported label (`--as <label>` or `LCR_AGENT`, default `agent`, for example `claude-code`). The label is shown in the UI but grants nothing. Several agents may work on one Review at once. lcr does no locking or claiming of Threads.

## 6. Core user journey

1. The developer (or their agent) makes changes in a git repo.
2. The developer runs `lcr server start` anywhere in the repo. The server starts for the **Workspace** (the repo root) and the browser opens.
3. The UI shows the diff of the working tree against `HEAD`, including untracked files.
4. The developer opens Line Threads and Workspace Threads. Each one is saved as a **Draft**. The first Thread starts a **Review**, which pins the **Base** to the `HEAD` the diff on screen was computed against.
5. The developer clicks **Submit**. Their Drafts become visible to agents as one **Submission**.
6. The developer asks the agent to address the review. The agent runs `lcr agent pending` once, edits code, comments on Threads, and resolves the ones it has finished (ideally with a closing Comment).
7. New Comments and resolved Threads appear in the UI live. When files change on disk, a banner offers **Reload**, which brings the diff up to date. The tab title shows how many Open Threads are waiting on the developer.
8. The developer sees the agent's replies and resolutions live, drafts replies, reopens and resolves, and Submits again.
9. When satisfied, the developer clicks **Complete Review**. It becomes a read-only **Completed Review**.

## 7. Functional requirements

### 7.1 Workspace and server

- **W1.** A Workspace is the git top-level directory (worktree root) containing the directory where the command was run. Each linked git worktree is its own Workspace.
- **W2.** One server per Workspace, started with `lcr server start`. It runs in the foreground until `lcr server stop` or Ctrl-C, with no idle shutdown. `lcr server start` always prints the URL (with its token) and opens the browser to it, unless `--no-open-browser` is given.
- **W3.** If a server is already running, `lcr server start` prints its URL, opens the browser to it (unless `--no-open-browser` is given) and exits successfully.
- **W4.** The server listens on a random free port, so several Workspaces can run at once.
- **W5.** Agent commands (`lcr agent …`) find the server by resolving the Workspace from their current directory and reading the server descriptor (port, token, pid) from that Workspace's data directory.
- **W6.** Agent commands never start a server. If none is running they fail immediately with a non-zero exit code and the hint `run "lcr server start" in this Workspace`.
- **W7.** Commands that need a Workspace exit with a clear error when run outside a git repo.
- **W8.** Bare `lcr` prints help, which mentions `lcr server start`. It does not start a server.

### 7.2 Review lifecycle

- **R1.** A Workspace has zero or one active Review.
- **R2.** A Review starts when a Reviewer creates the first Thread while no Review is active. Starting a Review pins the **Base** to the `HEAD` the Reviewer's diff on screen was computed against, or to the empty tree in a repo with no commits. The Base stays pinned until the Review is completed. If a Review has never been Submitted and its last remaining Draft Thread is deleted, the Review is discarded and the Base is unpinned.
- **R3.** Only the Reviewer, from the UI, can complete a Review. Completing it with Open Threads asks for confirmation, listing them and saying how many unsubmitted Drafts there are. Unsubmitted Drafts stay in the Completed Review as Drafts; they are never sent.
- **R4.** A Completed Review is kept in the data directory, read-only. The UI shows only the active Review.
- **R5.** Once a Review is completed, the Author's to-do list is empty until a new Review starts.

### 7.3 Diff

- **D1.** The main view is a single diff of the **working tree against the Base**. It always covers staged, unstaged and untracked changes together and honours `.gitignore`. There are no staged-only or unstaged-only views.
- **D2.** When no Review is active, the diff is against the current `HEAD`.
- **D3.** Unified and split layouts, syntax highlighting (bundled, so it works offline), expandable context, and git rename detection.
- **D4.** Binary files are listed as "changed, not reviewable". Lockfiles and recognised generated files are collapsed by default.
- **D5.** Detached HEAD, mid-rebase and mid-merge states need no special handling. Conflicted files show their conflict markers as content, with a warning banner.
- **D6.** The diff on screen changes only when the Reviewer asks for it. When files change on disk, the UI shows a banner with a **Reload** button, and clicking it brings the diff and Thread positions up to date. Everything shown for the loaded diff (expanded context, full files, the file tree, a collapsed file loaded on request) comes from the same moment as that diff, so it always matches what is on screen. A Thread created while the diff on screen is behind the disk is still anchored to the lines the Reviewer clicked on: it is placed at wherever those lines are now (T4), or flagged Outdated if they're gone (T5).

### 7.4 Threads and anchoring

- **T1.** A Thread is either a **Line Thread** (attached to a line or line range) or a **Workspace Thread** (attached to the change as a whole). A Review may have any number of either. Threads are created only by the Reviewer, in the UI.
- **T2.** A Line Thread may attach to any line of any file in the Workspace: deleted lines on the Base side, and added, context or unchanged lines on the working-tree side. Unchanged files use exactly the same anchoring as changed ones.
- **T3.** An anchor records the file path, the side, the line range, and a snapshot of the anchored lines plus a few lines of surrounding context.
- **T4.** When the file changes, lcr finds the anchor again by matching that content exactly. If it finds a match, the Thread moves. Renames detected by git carry the Thread to the new path.
- **T5.** If the anchor can't be found, the Thread is flagged **Outdated**. It stays visible at its last known position, shows its original snapshot, and keeps its status.
- **T6.** Comments are Markdown, with fenced code highlighted.

### 7.5 Drafts and Submission

- **S1.** Everything the Reviewer writes or changes (new Threads, replies, and resolving or reopening a Thread) is a **Draft** until Submitted. Drafts are visible only to the Reviewer.
- **S2.** Drafts are stored on the server and survive page reloads and server restarts. They can be edited or deleted until they are Submitted.
- **S3.** **Submit** sends all of the Reviewer's Drafts at once as one **Submission**.
- **S4.** Author Comments are posted immediately and appear in the UI live.

### 7.6 Thread status

- **ST1.** A Thread is **Open** or **Resolved**.
- **ST2.** Any participant (Reviewer or Author) may resolve a Thread or reopen a Resolved one, with an optional Comment. The CLI help and the Agent Skill strongly encourage Authors to resolve with a closing Comment ("Renamed in `foo.ts:12`").
  - **The Reviewer's resolve and reopen are Drafts** (S1) and apply on Submit. A Thread holds at most one pending resolve or reopen, and one can be Drafted only on a Thread that has already been Submitted. If a Thread gets both a reply and a resolve in the same Submission, it ends up Resolved with the reply as its closing Comment.
  - **The Author's resolve and reopen take effect immediately.** Resolving a Thread that is already Resolved, or reopening one that is already Open, succeeds and changes nothing; any Comment sent with it is still posted.
- **ST3.** Submitting a Reviewer Comment on a Resolved Thread reopens it. An Author's Comment on a Resolved Thread leaves it Resolved.
- **ST4.** The UI shows who resolved each Thread and when. If, by the time the Reviewer Submits, a Thread is already in the state their Drafted resolve or reopen asks for (for example, the Author resolved it first), that change is skipped, and the original resolver and time are kept.
- **ST5.** "Waiting on" is derived from the latest *submitted* Comment, not stored. An Open Thread whose latest submitted Comment is from a Reviewer is waiting on the Author; one whose latest submitted Comment is from an Author is waiting on the Reviewer. Resolving and reopening never count, so a Reviewer who reopens a Thread whose latest Comment is the Author's should add a Comment, or the Thread stays off the Author's to-do list; the UI points this out. A Draft reply changes neither "waiting on" nor the U4 count.

### 7.7 UI

- **U1.** A file sidebar shows changed files by default and has a toggle for the full Workspace tree. Unchanged files that have Line Threads appear in a separate **Commented** group.
- **U2.** A "Go to file" fuzzy finder covers the whole Workspace and honours `.gitignore`.
- **U3.** A Thread panel lists every Thread, filterable by status, Outdated, and waiting-on. It can be sorted by latest activity, which is how the Reviewer finds what changed since they last looked.
- **U4.** The tab title shows the number of Open Threads waiting on the Reviewer. lcr has no other notifications.
- **U5.** Keyboard navigation covers next and previous file, hunk and Thread, starting a comment, Submit, and resolve.
- **U6.** The UI never offers any action that writes to the working tree or repository (§4, [ADR 0003](../adr/0003-lcr-never-modifies-code-or-history.md)).

### 7.8 Agent protocol

The local HTTP/JSON API is the single source of truth for agents. The CLI is a thin wrapper around it ([ADR 0001](../adr/0001-http-api-core-with-cli-and-mcp-adapters.md)). Agents always act as the Author (§5).

- **P1.** **To-do list.** The Author's to-do list is the active Review's Open Threads that are waiting on the Author (ST5). When no Review is active, it is empty.
- **P2.** **`pending` output.** For each to-do Thread: the Thread id; its anchor (`path:start-end` or `workspace`); the anchored code with surrounding context, or, for an Outdated Thread, an Outdated note and its original snapshot; and the full Comment history. The default output is plain text formatted for an LLM to read, and `--json` gives structured output. When the list is empty it says why: no active Review, nothing Submitted yet, all Threads are Resolved, or every Open Thread is waiting on the Reviewer.
- **P3.** **Never blocks.** `pending` prints and exits immediately. There is no way to wait for work; the agent runs `pending` when the human asks it to.
- **P4.** **Writes.** Agents can post a Comment, and resolve or reopen a Thread, optionally with a Comment (ST2).

### 7.9 Agent onboarding

- **A1.** lcr ships **one Agent Skill** (`SKILL.md` in the shared Agent Skills format). It teaches the agent, explicitly, to:
  1. run `lcr agent pending` once, and only when the human asks; never sleep, poll or loop on it;
  2. address each Thread, then resolve it with a closing Comment, or comment and leave it Open;
  3. for an Outdated Thread, work from the snapshot in the output;
  4. when the list is empty, pass on the reason `pending` gives;
  5. when no server is running, tell the human to run `lcr server start` rather than starting anything itself.
- **A2.** `lcr skill install` detects which supported agents are installed and copies the skill into each one's skills directory. It installs user-wide by default; `--project` installs into the repo and `--agent <name>` limits it to one agent. Supported agents: Claude Code, Codex, Antigravity and pi. Each agent's skills paths are kept in a table in the code and confirmed by testing against the real agent before launch (§13).
- **A3.** `lcr skill print` prints the same content as the Agent Skill (A1), to paste into `AGENTS.md`, `CLAUDE.md` or similar, for agents without skill support.

### 7.10 Data storage

- **DS1.** Review data is stored per Workspace under the per-user data directory: `$XDG_DATA_HOME/lcr/workspaces/<hash-of-canonical-path>/`, falling back to `~/.local/share` on Linux and `~/Library/Application Support` on macOS ([ADR 0002](../adr/0002-review-data-in-per-user-data-dir.md)).
- **DS2.** lcr writes nothing into the working tree or the VCS metadata directory.
- **DS3.** Each data folder records the path of the Workspace it belongs to, so orphaned folders (whose Workspace path no longer exists) can be found and removed by hand ([ADR 0002](../adr/0002-review-data-in-per-user-data-dir.md)).
- **DS4.** The data directory is readable and writable only by the user (`0700`, with the token file at `0600`).
- **DS5.** Because of DS2, the Base is pinned by SHA with no ref, so after an amend or reset `git gc` could prune it. If the Base is missing, the diff (D1) fails cleanly with a banner.

## 8. Security and privacy

- **SEC1.** The server binds to `127.0.0.1` only.
- **SEC2.** Each launch generates a random token, and every API request must carry it. The browser gets it from the launch URL, swaps it for an `HttpOnly; SameSite=Strict` cookie, and strips it from the address bar. Agents read it from the token file in the data directory and send it as a bearer token.
- **SEC3.** `Host` and `Origin` headers are checked, which blocks DNS-rebinding and cross-site requests. No CORS is allowed.
- **SEC4.** By default, lcr makes **zero outbound network calls at runtime**: no CDN assets, telemetry, analytics, update checks or crash reporting. All UI assets are bundled. Any future metrics or tracing export is opt-in only and has no built-in destination: the user supplies the endpoint (typically a local collector).
- **SEC5.** The threat this protects against is any other web page in the user's browser reading their code, or injecting Comments that an agent would treat as instructions.

## 9. CLI surface (draft)

| Command | Purpose |
|---|---|
| `lcr` | Print help and mention `lcr server start`. Never starts a server |
| `lcr server start [--no-open-browser]` | Start the server for this Workspace, print its URL and open the browser, or do the same for a running one |
| `lcr server stop` | Stop this Workspace's server |
| `lcr agent pending [--json]` | Print the Author's to-do list and exit; if it is empty, say why |
| `lcr agent show <thread-id> [--json]` | Print one Thread in full |
| `lcr agent comment <thread-id> [<markdown> \| -]` | Post a Comment (text from the argument or stdin) |
| `lcr agent resolve <thread-id> [-m <markdown>]` | Resolve, optionally with a closing Comment |
| `lcr agent reopen <thread-id> [-m <markdown>]` | Reopen a Resolved Thread, optionally with a Comment |
| `lcr skill install [--project] [--agent <name>]` | Install the Agent Skill |
| `lcr skill print` | Print the Agent Skill as Markdown (A1 and A3 are the same content) |

Options: `--as <label>` / `LCR_AGENT` (default `agent`) applies to `lcr agent *`. There is no `--role`: agent commands always act as the Author (§5).

## 10. Technology and distribution

- TypeScript, built with **Bun**. Published to npm, so users can run it with `npx`/`npm i -g` or `bunx`/`bun add -g`. The published runtime targets **Node ≥ 24** only. Bun is the development and build tool, and Bun users run lcr under Node through its `node` shebang ([ADR 0004](../adr/0004-node-is-the-only-supported-runtime.md)).
- VCS access sits behind an interface designed with jj's model in mind, so jj can be added later (§14.2). The MVP has a git implementation only.
- Supported platforms: Linux and macOS. Windows is best-effort.

## 11. Non-functional requirements (targets)

- **Responsiveness:** the Reload banner appears within about 1 s of a change on disk.
- **Scale:** stays usable on diffs of thousands of changed lines and hundreds of files (diff rendering is virtualised).
- **Durability:** no Draft or Comment is lost when the server crashes or restarts.
- **Agent ergonomics:** every `lcr agent` command returns, or fails with a useful hint, within a few seconds. None blocks.

## 12. Success criteria

- A developer can go from `lcr server start` to a first Submission in under a minute on a fresh repo.
- An agent with nothing but the Agent Skill (or `lcr skill print`), when asked, runs `lcr agent pending` once, addresses the Threads, comments and resolves, across at least two Submissions, with no lcr-specific integration code. This is checked against Claude Code, Codex, Antigravity and pi.

## 13. Open questions

1. **npm package name.** `lcr` is probably taken on npm, so a scoped or alternative package name is needed. The binary stays `lcr`.
2. **Skills directories per agent.** The shared Agent Skills format is consistent, but install paths differ and have changed over time, so none of this is confirmed until it is tested against the real agent. A shared project path, `.agents/skills/`, is emerging: Claude Code uses `.claude/skills/` and `~/.claude/skills/`, while Antigravity ([docs](https://antigravity.google/docs/skills/)) and pi ([docs](https://docs.pi.dev/latest/skills)) both read `.agents/skills/` in the project. Their user-wide paths differ: `~/.gemini/config/skills/` for Antigravity, and `~/.agents/skills/` or `~/.pi/agent/skills/` for pi. Codex needs checking against its official docs. opencode is not a launch target and is served by `lcr skill print` (A3).

## 14. Future work

Nothing in this section is part of the MVP. It is grouped by milestone.

### 14.1 v1

- **Since last Submission.** Makes each iteration cheap to review by showing what changed since the last Submission and which Threads were newly resolved. In the MVP, the Thread panel's sort by latest activity (U3) fills this role.
  - A **Since last Submission** view shows the code diff between the latest Submission's snapshot and the current working tree, alongside the main view against the Base. The Reviewer can pick an earlier Submission to compare against.
  - The view lists the Comments posted since that Submission and a **Newly resolved** section of Threads resolved since then, each with who resolved it and its closing Comment.
  - Each file has a **Viewed** checkmark, which clears automatically when that file's content changes after it was marked.
  - To power this, each Submission records a **snapshot of the working tree** at that moment.
  - **Decision required before v1: snapshot storage.** Per DS2, snapshots can't use refs in `.git/`. The options are storing file contents in lcr's data directory or writing unreferenced git objects. Writing objects into `.git/` breaks DS2, and git may garbage-collect them. The MVP already writes a snapshot tree of the working tree on every diff into lcr's own object directory ([ADR 0006](../adr/0006-loaded-diff-is-read-from-a-per-sync-snapshot-tree.md)), but wipes it on every server start, so keeping snapshots across restarts is still open.
- **Re-pinning the Base.** The Reviewer may re-pin the Base of the active Review (for example, after the Author commits). Re-pinning re-anchors every Line Thread (§7.4), flags any that can no longer be located as Outdated rather than dropping them, and is recorded in the Review's history.
- **Auto-refreshing diff.** On-disk changes appear in the diff without a Reload, as long as that doesn't move code the Reviewer is reading or commenting on.
- **Approximate anchor matching.** When the exact match in T4 fails, lcr tries an approximate match before flagging the Thread Outdated.
- **Open in editor links.** Configurable links from files and Threads (for example `vscode://file/…`, or a command built from `$EDITOR`).
- **History view.** A read-only list of Completed Reviews, which the MVP already keeps (R4).
- **Desktop notifications.** An optional browser desktop notification (Notification API, permission requested on first use) when new Author activity arrives. Browser-only, with nothing external (SEC4).
- **MCP adapter.** `lcr agent mcp` (stdio) exposes everything the CLI can do as MCP tools, talking to the same HTTP API ([ADR 0001](../adr/0001-http-api-core-with-cli-and-mcp-adapters.md)).
- **`lcr data list|reattach|rm`.** Lists orphaned data folders (using the Workspace path recorded per DS3), re-attaches a folder to a moved Workspace, and deletes data.
- **opencode support in `lcr skill install`.** Until it lands, opencode is served by `lcr skill print` (A3).

### 14.2 After v1

- **jj support.** Workspace = jj workspace root. The working-copy commit `@` takes the place of the working tree, and the Base is a revision (by default `@-`, pinned at Review start).
- **Suggested-change blocks** in Comments, delivered to Authors as structured data.
- **Agent Reviewers.** An agent Reviewer has no draft step: one API call creates its Threads and Comments and Submits them atomically. Its to-do list would be the Open Threads it opened that are waiting on the Reviewer. It would also need to reopen Threads. None of this is in the MVP agent API (§5).
- **Authors opening Threads**, for example a Workspace Thread saying "I also refactored X, please look".
- **Agent notification.** `wait`, which blocks until the to-do list has work; asynchronous notification of agents; and agent-specific hooks (for example, a Claude Code Stop hook that runs `lcr agent pending`).
- **Coordination between multiple Authors** (claiming Threads).
- **View filters:** staged / unstaged / all, and path filters, remembered per directory. Design note: "staged only" compares the index with `HEAD`, which is ill-defined once the Base ≠ `HEAD`.
