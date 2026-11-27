# PRD: lcr — Local Code Review

| | |
|---|---|
| **Status** | Draft v1 |
| **Date** | 2026-11-27 |
| **Vocabulary** | [GLOSSARY.md](./GLOSSARY.md). Capitalised terms (Workspace, Review, Thread, …) are used exactly as defined there. |
| **Decisions** | [docs/adr/](./docs/adr/) |

## 1. Summary

lcr is a web UI that runs locally for reviewing a repository's uncommitted changes and iterating on them with a coding agent. A human Reviewer reads the diff in their browser and opens Threads on lines, ranges or the Workspace as a whole. They send their Drafts to the agent as a Submission. The agent (the Author) reads the Threads, replies, changes the code and resolves Threads, and all of that appears live in the UI. Everything runs on the user's machine: no cloud, no accounts, and no outbound network traffic from lcr itself.

lcr works with any agent. Agents talk to it through a local HTTP API, normally via the `lcr` CLI (which works with any agent that can run shell commands) or an MCP adapter, and they learn the workflow from a single shipped Agent Skill.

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
4. Make each iteration cheap to review: show what changed *since the last Submission*, and which Threads were newly resolved.
5. Keep all data on the machine, as a guarantee anyone can check.

## 4. Non-goals (v1)

- **Modifying code or history.** lcr never stages, unstages, discards, commits, edits files, or applies suggestions ([ADR 0003](./docs/adr/0003-lcr-never-modifies-code-or-history.md)).
- **Hosted or multi-user collaboration.** There are no accounts, sharing, or remote access.
- **Integration with GitHub, GitLab or other forges.**
- **jj support.** It is planned (see §14), but v1 is git only.
- **Suggested-change blocks** in Comments. Comments are Markdown only.
- **Agent-specific hooks** (for example, a Claude Code Stop hook).
- **Controlling the agent's own network use.** lcr cannot stop an agent from sending code to its model provider.

## 5. Participants

| Role | Who | Can |
|---|---|---|
| **Reviewer** | The human in the browser (always a Reviewer in v1), or an agent connected with `--role reviewer` | Open Threads, write Drafts, Submit, comment, resolve, reopen |
| **Author** | Usually a coding agent, connected with `--role author` (the default) | Read its to-do list, comment, resolve, and change code outside lcr |

Agents identify themselves with a self-reported label (`--as <label>` or `LCR_AGENT`, for example `claude-code`). The label is shown in the UI but grants no permissions. Several agents may work on one Review at once. v1 does no locking or claiming of Threads.

## 6. Core user journey

1. The developer (or their agent) makes changes in a git repo.
2. The developer runs `lcr` anywhere in the repo. The server starts for the **Workspace** (the repo root) and the browser opens.
3. The UI shows the diff of the working tree against `HEAD`, including untracked files.
4. The developer opens Line Threads and Workspace Threads. Each one is saved as a **Draft**. The first Thread starts a **Review**, which pins the **Base** to the `HEAD` at that moment.
5. The developer clicks **Submit**. Their Drafts become visible to agents as one **Submission**.
6. The agent receives the Threads, through `lcr pending`, through `lcr wait` returning, or because the developer says "address the review". It edits code, comments on Threads, and resolves the ones it has finished (ideally with a closing Comment).
7. The UI updates live: changes in the diff, new Comments, and resolved Threads. The tab title shows how many Threads are waiting on the developer.
8. The developer opens **Since last Submission** to see only the code changed since step 5, the new Comments, and a **Newly resolved** list. They reply, reopen or resolve, and Submit again.
9. When satisfied, the developer clicks **Complete Review**. It becomes a read-only **Completed Review** in history.

## 7. Functional requirements

### 7.1 Workspace and server

- **W1.** A Workspace is the git top-level directory (worktree root) containing the directory where `lcr` was run. Each linked git worktree is its own Workspace.
- **W2.** One server per Workspace. It runs in the foreground until `lcr stop` or Ctrl-C, with no idle shutdown.
- **W3.** If a server is already running for the Workspace, `lcr` opens the browser to it and exits.
- **W4.** The server listens on a random free port, so several Workspaces can run at once.
- **W5.** Agent commands find the server by resolving the Workspace from their current directory and reading the server descriptor (port, token, pid) from that Workspace's data directory.
- **W6.** The server must already be running before agents can interact. If it isn't, every agent-facing command fails fast with a distinct exit code and the hint `run "lcr" in this Workspace`. The CLI never starts a server on its own.
- **W7.** Running outside a git repo exits with a clear error.

### 7.2 Review lifecycle

- **R1.** A Workspace has zero or one active Review.
- **R2.** A Review starts when a Reviewer creates the first Thread while no Review is active. Starting a Review pins the **Base** to the current `HEAD`, or to the empty tree in a repo with no commits.
- **R3.** Only a human Reviewer can complete a Review, from the UI. Completing it with Open Threads asks for confirmation and lists them.
- **R4.** A Completed Review is kept and can be browsed read-only from a history view.
- **R5.** Once a Review is completed, agents' to-do lists are empty until a new Review starts.
- **R6.** A Reviewer may **re-pin the Base** of the active Review (for example, after the Author commits). Re-pinning re-anchors every Line Thread (§7.4), flags any that can no longer be located as Outdated rather than dropping them, and is recorded in the Review's history.

### 7.3 Diff

- **D1.** The main view is a single diff of the **working tree against the Base**. It covers staged, unstaged and untracked changes and honours `.gitignore`.
- **D2.** A filter limits the view to staged only, unstaged only, or all (the default).
- **D3.** When no Review is active, the diff is against the current `HEAD`.
- **D4.** Unified and split layouts, syntax highlighting (bundled, so it works offline), expandable context, and git rename detection.
- **D5.** Binary files are listed as "changed, not reviewable". Lockfiles and recognised generated files are collapsed by default.
- **D6.** Detached HEAD, mid-rebase and mid-merge states need no special handling. Conflicted files show their conflict markers as content, with a warning banner.
- **D7.** The UI updates live as files change on disk, with no manual refresh.

### 7.4 Threads and anchoring

- **T1.** A Thread is either a **Line Thread** (attached to a line or line range) or a **Workspace Thread** (attached to the change as a whole). A Review may have any number of either.
- **T2.** A Line Thread may attach to any line of any file in the Workspace: deleted lines on the Base side, and added, context or unchanged lines on the working-tree side. Unchanged files use exactly the same anchoring as changed ones.
- **T3.** An anchor records the file path, the side, the line range, and a snapshot of the anchored lines plus a few lines of surrounding context.
- **T4.** When the file changes, lcr finds the anchor again by matching that content, exactly first and then approximately. If it finds a match, the Thread moves. Renames detected by git carry the Thread to the new path.
- **T5.** If the anchor can't be found, the Thread is flagged **Outdated**. It stays visible at its last known position, shows its original snapshot, and keeps its status.
- **T6.** Comments are Markdown, with fenced code highlighted.

### 7.5 Drafts and Submission

- **S1.** Everything a human Reviewer writes (new Threads, replies, and reopening a Thread by replying) is a **Draft** until Submitted. Drafts are visible only to their author.
- **S2.** Drafts are stored on the server and survive page reloads and server restarts. They can be edited or deleted until they are Submitted.
- **S3.** **Submit** sends all of the Reviewer's Drafts at once as one **Submission**.
- **S4.** An agent Reviewer has no draft step. One API call creates its Threads and Comments and Submits them atomically.
- **S5.** Author Comments are posted immediately and appear in the UI live.
- **S6.** Each Submission records a **snapshot of the working tree** at that moment, which powers §7.7.

### 7.6 Thread status

- **ST1.** A Thread is **Open** or **Resolved**.
- **ST2.** Any participant (Reviewer or Author) may resolve a Thread, with an optional closing Comment. The CLI help and the Agent Skill strongly encourage Authors to include one ("Renamed in `foo.ts:12`").
- **ST3.** A Reviewer reopens a Thread explicitly or by Submitting a new Comment on it.
- **ST4.** The UI shows who resolved each Thread and when.
- **ST5.** "Waiting on" is derived from the latest Comment, not stored. An Open Thread whose latest Comment is from a Reviewer is waiting on the Author. One whose latest Comment is from an Author is waiting on the Reviewer.

### 7.7 Since last Submission

- **I1.** A **Since last Submission** view shows the code diff between the latest Submission's snapshot and the current working tree, alongside the main view against the Base. The Reviewer can pick an earlier Submission to compare against.
- **I2.** This view lists the Comments posted since that Submission and a **Newly resolved** section of Threads resolved since then, each with who resolved it and its closing Comment.
- **I3.** Each file has a **Viewed** checkmark, which clears automatically when that file's content changes after it was marked.

### 7.8 UI

- **U1.** A file sidebar shows changed files by default and has a toggle for the full Workspace tree. Unchanged files that have Line Threads appear in a separate **Commented** group.
- **U2.** A "Go to file" fuzzy finder covers the whole Workspace and honours `.gitignore`.
- **U3.** A Thread panel lists every Thread, filterable by status, Outdated, and waiting-on.
- **U4.** The tab title shows the number of Threads waiting on the human Reviewer. An optional browser desktop notification (permission requested on first use) fires when new Author activity arrives. Both are browser-only, with nothing external.
- **U5.** Keyboard navigation covers next and previous file, hunk and Thread, starting a comment, Submit, and resolve.
- **U6.** Configurable **Open in editor** links (for example `vscode://file/…`, or a command built from `$EDITOR`).
- **U7.** A history view lists Completed Reviews (read-only).
- **U8.** The UI never offers any action that writes to the working tree or repository (Non-goals).

### 7.9 Agent protocol

The local HTTP/JSON API is the single source of truth for agents. The CLI and the MCP adapter are thin wrappers around it ([ADR 0001](./docs/adr/0001-http-api-core-with-cli-and-mcp-adapters.md)).

- **P1.** **To-do lists.** An **Author's** to-do list is the active Review's Open Threads whose latest Comment is a submitted Reviewer Comment. An **agent Reviewer's** to-do list is the Open Threads it opened whose latest Comment is from an Author.
- **P2.** **`pending` output.** For each to-do Thread: the Thread id; its anchor (`path:start-end` or `workspace`); the anchored code with surrounding context, plus an Outdated note if it applies; and the full Comment history. The default output is plain text formatted for an LLM to read, and `--json` gives structured output.
- **P3.** **Waiting.** `lcr wait` blocks until the caller's to-do list has work, or until `--timeout` runs out (default 90 s, so it stays under common agent shell-tool timeouts). Distinct exit codes mean *work available*, *timed out (call again)*, and *server not running*.
- **P4.** **Writes.** Agents can post a Comment, resolve (optionally with a closing Comment), and, for Reviewers only, reopen a Thread or create Threads and Submit them atomically.
- **P5.** Everything the CLI can do is also exposed as MCP tools by `lcr mcp` (stdio), which talks to the same HTTP API.
- **P6.** When no Review is active, every to-do list is empty.

### 7.10 Agent onboarding

- **A1.** lcr ships **one Agent Skill** (`SKILL.md` in the shared Agent Skills format) that teaches the workflow: check `pending`, address the Threads, comment and resolve with closing notes, and optionally loop on `wait`.
- **A2.** `lcr skill install` detects which supported agents are installed and copies the skill into each one's skills directory. It installs user-wide by default; `--project` installs into the repo and `--agent <name>` limits it to one agent. Supported at launch: Claude Code, Codex, opencode, Antigravity and pi. Each agent's skills paths are kept in a table in the code (see §13).
- **A3.** `lcr agent-instructions` prints the same guidance to paste into `AGENTS.md`, `CLAUDE.md` or similar, for agents without skill support.

### 7.11 Data storage

- **DS1.** Review data is stored per Workspace under the per-user data directory: `$XDG_DATA_HOME/lcr/workspaces/<hash-of-canonical-path>/`, falling back to `~/.local/share` on Linux and `~/Library/Application Support` on macOS ([ADR 0002](./docs/adr/0002-review-data-in-per-user-data-dir.md)).
- **DS2.** lcr writes nothing into the working tree or the VCS metadata directory. (Submission snapshots must respect this; see §13.)
- **DS3.** Each data folder records the path of the Workspace it belongs to. `lcr data` lists orphaned folders (whose Workspace path no longer exists), re-attaches a folder to a moved Workspace, and deletes data.
- **DS4.** The data directory is readable and writable only by the user (`0700`, with the token file at `0600`).

## 8. Security and privacy

- **SEC1.** The server binds to `127.0.0.1` only.
- **SEC2.** Each launch generates a random token, and every API request must carry it. The browser gets it from the launch URL, swaps it for an `HttpOnly; SameSite=Strict` cookie, and strips it from the address bar. Agents read it from the token file in the data directory.
- **SEC3.** `Host` and `Origin` headers are checked, which blocks DNS-rebinding and cross-site requests. No CORS is allowed.
- **SEC4.** lcr makes **zero outbound network calls at runtime**: no CDN assets, telemetry, analytics, update checks or crash reporting. All UI assets are bundled. This can be verified by running with networking disabled.
- **SEC5.** The threat this protects against is any other web page in the user's browser reading their code, or injecting Comments that an agent would treat as instructions.

## 9. CLI surface (draft)

| Command | Purpose |
|---|---|
| `lcr` | Start the server for this Workspace (or attach to a running one) and open the browser |
| `lcr stop` | Stop this Workspace's server |
| `lcr pending [--json]` | Print the caller's to-do list |
| `lcr wait [--timeout <s>]` | Block until there is work or the timeout runs out |
| `lcr show <thread-id> [--json]` | Print one Thread in full |
| `lcr comment <thread-id> [<markdown> \| -]` | Post a Comment (text from the argument or stdin) |
| `lcr resolve <thread-id> [-m <markdown>]` | Resolve, optionally with a closing Comment |
| `lcr reopen <thread-id> [-m <markdown>]` | Reopen (Reviewer role only) |
| `lcr submit <file.json \| ->` | Create Threads and Comments and Submit them atomically (Reviewer role only) |
| `lcr mcp` | Run the MCP adapter over stdio |
| `lcr skill install [--project] [--agent <name>]` | Install the Agent Skill |
| `lcr agent-instructions` | Print agent guidance as Markdown |
| `lcr data <list\|reattach\|rm>` | Manage stored data and orphaned folders |

Options that apply to all agent commands: `--as <label>` / `LCR_AGENT`, and `--role author|reviewer` / `LCR_ROLE` (default `author`).

## 10. Technology and distribution

- TypeScript, built with **Bun**. Published to npm, so users can run it with `npx`/`npm i -g` or `bunx`/`bun add -g`. Because users may run it under either Node or Bun, the published runtime must not depend on Bun-only APIs without a Node fallback.
- VCS access sits behind an interface designed with jj's model in mind (see §14). v1 has a git implementation only.
- Supported platforms: Linux and macOS. Windows is best-effort in v1.

## 11. Non-functional requirements (targets)

- **Responsiveness:** on-disk changes appear in the UI within about 1 s.
- **Scale:** stays usable on diffs of thousands of changed lines and hundreds of files (diff rendering is virtualised).
- **Durability:** no Draft or Comment is lost when the server crashes or restarts.
- **Agent ergonomics:** every agent command finishes, or fails with a useful hint, well within a 2-minute shell-tool timeout (except `wait`, which is bounded by `--timeout`).

## 12. Success criteria

- A developer can go from `lcr` to a first Submission in under a minute on a fresh repo.
- An agent with nothing but the Agent Skill (or `lcr agent-instructions`) can work through a full review loop (pending, address, comment and resolve, then the next Submission) with no lcr-specific integration code. This is checked against at least Claude Code, Codex and opencode.
- Running with networking disabled has no effect on functionality.

## 13. Open questions

1. **npm package name.** `lcr` is probably taken on npm, so we need a scoped or alternative package name. The binary stays `lcr`.
2. **Skills directories per agent.** The shared Agent Skills format is consistent, but install paths differ and have changed over time. A shared project path, `.agents/skills/`, is emerging, while Claude Code uses `.claude/skills/` and `~/.claude/skills/`. Each target's paths need checking against its official docs before launch, especially Codex, opencode, Antigravity and pi.
3. **Snapshot storage.** Per DS2, Submission snapshots can't use refs in `.git/`. We need to decide between storing file contents in lcr's data directory and writing unreferenced git objects. Writing objects arguably breaks DS2, and git may garbage-collect them.
4. **Can Authors open Threads?** For example, a Workspace Thread saying "I also refactored X, please look". This was not decided. v1 currently assumes Authors only respond to existing Threads.

## 14. Future work

- **jj support.** Workspace = jj workspace root. The working-copy commit `@` takes the place of the working tree, and the Base is a revision (by default `@-`, pinned at Review start). There's no staging area, so the staged/unstaged filter goes away.
- Suggested-change blocks in Comments, delivered to Authors as structured data.
- Per-agent hook recipes (for example, a Claude Code Stop hook that runs `lcr pending`).
- Coordination between multiple Authors (claiming Threads).
- Remembering per-directory filters in monorepos.
