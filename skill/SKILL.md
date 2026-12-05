---
name: lcr
description: Address local code review Threads from lcr (Local Code Review) when asked by the human Reviewer.
---

<!-- lcr-managed-skill -->

# lcr — Local Code Review (Author Workflow)

Use the `lcr` CLI to read and respond to local code review Threads created by the human Reviewer in the browser UI.

## Rules

1. **Run `lcr agent pending` once, and only when the human asks.** Never sleep, poll, or loop waiting for new review feedback.
2. **Address every pending Thread**, then either:
   - resolve it with a closing Comment explaining what you changed:
     `lcr agent resolve <id> -m "Renamed helper in src/foo.ts:12"`
   - or post a Comment and leave it Open if you need clarification or disagree:
     `lcr agent comment <id> "Kept the existing signature because ..."`
3. **For an Outdated Thread**, the original lines moved or were removed; work from the code snapshot printed in the `lcr agent pending` output.
4. **When `lcr agent pending` reports an empty list**, pass on the exact reason it gives (no active Review, nothing Submitted yet, all Threads are Resolved, or every Open Thread is waiting on the Reviewer) and stop.
5. **When no server is running**, tell the human to run `lcr server start` in this Workspace. Never start `lcr server start` yourself.

## Commands

- `lcr agent pending [--json]` — List Open Threads waiting on the Author.
- `lcr agent show <id> [--json]` — Show a single Thread in full (accepts `12` or `#12`).
- `lcr agent comment <id> <markdown>` — Post a Comment (pass `-` to read Markdown from stdin).
- `lcr agent resolve <id> [-m <markdown>]` — Resolve a Thread, ideally with a closing Comment.
- `lcr agent reopen <id> [-m <markdown>]` — Reopen a Resolved Thread, optionally with a Comment.

Set `--as <label>` or `LCR_AGENT=<label>` to identify yourself in the UI (default: `agent`).
