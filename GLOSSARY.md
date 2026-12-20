# Local Code Review

A lightweight, turn-based tool for a person to leave inline feedback on uncommitted changes in their editor and hand those notes off to a coding agent via minimal code pointers.

## Language

### Participants

**Reviewer**:
The human inspecting changes in the editor who creates, edits, deletes, resolves, reopens, and clears **Comments**.
_Avoid_: User, human (as a role name)

**Author**:
The coding agent (or person) reading **Comments** via their **Pointers**, editing code outside `lcr`, and marking items **Resolved**.
_Avoid_: Agent (as a role name), assistant, implementer

### Scope

**Workspace**:
The git working tree being reviewed; each linked worktree is its own isolated **Workspace**.
_Avoid_: Session, project, repo (when meaning the active working tree)

**Side**:
Which version of a file a **Comment** attaches to: **After** or **Before**.
_Avoid_: Pane, column, half

**After**:
The **Side** representing the current working-tree version of a file.
_Avoid_: New side, right side, head

**Before**:
The **Side** representing the prior git revision of a file shown on the left side of a diff.
_Avoid_: Old side, left side, base

### Feedback

**Comment**:
A single reviewer note attached to a **Line Range** on a specific **Side** of a file in a **Workspace**, carrying a numeric identifier and a **Status**.
_Avoid_: Thread, reply, conversation, discussion

**Line Range**:
The inclusive one-based start and end line numbers identifying where a **Comment** attaches (a single line when start equals end).
_Avoid_: Anchor, span, selection, hunk

**Pointer**:
The compact file-path and **Line Range** reference (marked when on the **Before** **Side**) presented to an **Author** without embedded source code.
_Avoid_: Citation, snippet, link, reference

### Status

**Status**:
The lifecycle state of a **Comment**: either **Open** or **Resolved**.
_Avoid_: State, stage, phase

**Open**:
A **Comment** that still needs attention from the **Author** or verification from the **Reviewer**.
_Avoid_: Active, unresolved, pending

**Resolved**:
A **Comment** marked as addressed; it remains visible in collapsed form until reopened or cleared.
_Avoid_: Closed, completed, done, archived
