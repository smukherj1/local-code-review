# The Reviewer's status changes are Drafts; the Author's are immediate

When the Reviewer resolves or reopens a Thread in the UI, the change is a Draft, like their Comments: it is visible only to them and applies on Submit. A Thread holds at most one pending change, and only a Thread that has already been Submitted can have one. When the Author resolves or reopens with `lcr agent resolve|reopen`, the change takes effect immediately, like their Comments. So each role's status changes behave exactly like that role's Comments, and a Reviewer who writes "please also rename X" and resolves another Thread sends both together.

Because a Drafted change can go stale before Submit, Submit skips a change whose target state already holds (for example, the Author resolved first) and keeps the original resolver and time. Resolving and reopening never count towards "waiting on", which is derived from the latest submitted Comment alone: a reopen with no Comment tells the Author nothing to do, so the UI suggests adding one. An Author's Comment on a Resolved Thread leaves it Resolved, and a Reviewer's submitted Comment on one reopens it.

## Considered Options

- **The Reviewer's resolve and reopen take effect immediately**: an agent running `pending` between a reopen and the matching Submit would see a Thread reopened with no explanation, and the Reviewer couldn't undo a misclick before the agent saw it.
- **Only the Reviewer can reopen**: an Author that resolved a Thread by mistake would have no way to take it back.
- **A reopen counts as a Reviewer reply for "waiting on"**: puts a Thread on the Author's to-do list with nothing new to act on.
