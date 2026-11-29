# git runs against a private index and object directory

To diff the working tree against the Base, including untracked files and renames to untracked paths, lcr has the user's `git` compute the diff. It points git at a private copy of the index and a private object directory in lcr's data dir:

```
GIT_INDEX_FILE=<data>/scratch-index                 # copy of the real index
GIT_OBJECT_DIRECTORY=<data>/objects                 # all object writes land here
GIT_ALTERNATE_OBJECT_DIRECTORIES=<repo object dir>  # reads still see the repo
GIT_OPTIONAL_LOCKS=0
git add -N <untracked files>    # intent-to-add, in the scratch index only
git diff -M <base> …
```

This gives us git's own rename detection and `.gitignore` handling. It also honours DS2 strictly: `git add -N` writes the empty blob, and that write lands in lcr's object directory. Testing confirmed the repo's index and `.git/objects` stay byte-for-byte unchanged. A reader seeing these environment variables on every git call might take them for over-engineering and remove them. Don't: without them, lcr would write to `.git/`, or would miss untracked files and their renames.

## Considered Options

- **Plain `git diff <base>` plus `git ls-files --others`**: untracked files have to be synthesised as additions, and renames from a tracked to an untracked path (a plain `mv`) are lost.
- **`git add -N` against the real index**: changes the user's index under them, which breaks [ADR 0003](./0003-lcr-never-modifies-code-or-history.md).
- **Diffing in JS from blob and file contents**: full control, but means reimplementing git's rename detection and ignore rules.

## Consequences

The private object directory is also a candidate for storing v1's per-Submission working-tree snapshots (PRD §14.1) without breaking DS2. That decision is still open.
