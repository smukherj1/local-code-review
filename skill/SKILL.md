---
name: lcr
description: Address local code review comments from lcr when asked by the reviewer.
---

# lcr — Local Code Review

When asked to address review feedback:

1. Run `lcr list` once to fetch open comments (do not poll or watch).
2. For each comment, inspect `path:line` (or `path:start-end`). For `(before)` pointers, run `git diff` to see the removed or changed code.
3. Make the requested code changes.
4. Run `lcr resolve <id>` (or multiple IDs) as each item is addressed.
5. If `lcr list` prints `No open review comments.`, report that and stop.

Useful flags: `lcr list --all`, `lcr list --json`, `lcr clear [--resolved]`.
