# The loaded diff is read from a per-sync snapshot tree

Every sync stages the working tree into lcr's scratch index (`git add -A`), writes it out with `git write-tree`, and diffs the Base against that tree (`git diff -M <base> <snapshot>`), all against lcr's private object directory ([ADR 0005](./0005-git-runs-against-a-private-index-and-object-directory.md)). The diff response names the snapshot id, and every later read for that diff (file text, expanded context, **Load anyway**, the file tree) names it too, so what the UI shows always matches the diff on screen, however much the disk has changed since (D6). Anchors relocate against the same tree. A reader might expect working-tree content to be read straight from disk. Don't change it to that: a file edited between the Reload and the click on "expand context" would then show lines that aren't in the diff, and Threads could be placed against code the Reviewer never saw.

Snapshots live only as long as the server process. `<data>/objects` is deleted when the server starts, and no snapshot id is stored in SQLite, so a restart simply means the UI loads a new diff.

## Considered Options

- **Read working-tree content from disk**: simpler, but the full-file view, expanded context and the diff can disagree as soon as the agent edits a file.
- **Cache file contents in the server's memory per diff**: duplicates what git's object store already does, and doesn't give git a tree to diff and detect renames against.
- **Keep snapshots across restarts**: needed later for v1's per-Submission snapshots (PRD §14.1), but the MVP has no use for them, and keeping them means deciding how they are garbage-collected.

## Consequences

Each sync writes blobs for every changed and untracked file. Too many untracked files (D4) stop the sync before `git add -A`, so a missing `.gitignore` can't make it stall.
