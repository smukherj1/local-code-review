# Model reviews as turn-based, single-note comments with manual handoff

Each review item is a single reviewer note (`canReply = false`) with a binary `open` / `resolved` status, handed off manually when the reviewer asks an agent to run `lcr list`. We intentionally dropped the Draft/Submit batching state machine, threaded replies, snapshot freezing, and anchor relocation because reviews happen after an agent finishes a pass rather than concurrently while it edits, and the agent responds in its own chat.

## Considered Options

- **Draft/Submit batching + threaded conversations**: adds state-machine and UI complexity to guard against premature triggers and duplicate chat-like discussions that the agent already handles in its own session.
- **Frozen snapshots + anchor relocation**: protects against concurrent edits during a review, which does not occur in a turn-based workflow and requires private git object stores.

## Consequences

- `lcr list` returns minimal `path:line` pointers (with `(before)` for old-side comments) and no embedded code snippets; the agent inspects the workspace files and `git diff` directly.
- File-level and workspace-level comments are deferred out of v1 so every comment maps cleanly to a line or line range in VS Code.
