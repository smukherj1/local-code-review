# Review data lives in a per-user data directory, not inside the repo

Review data for a Workspace is stored under the per-user data directory (`$XDG_DATA_HOME/lcr/workspaces/<hash-of-canonical-workspace-path>/`), not inside the repository or its VCS metadata directory. This keeps lcr independent of any VCS's internal layout (a non-colocated jj repo has no `.git/`), and it never puts files in the working tree, where they would show up in the diff being reviewed. The cost is that data is keyed by path, so moving a Workspace orphans its data. Each data folder records the path it belongs to, so orphans can be found and re-attached.

## Considered Options

- **Inside `.git/` (later `.jj/`)**: data moves and is deleted with the repo, but each VCS needs its own layout, and it writes into directories lcr doesn't own.
- **In the working tree (e.g. `.reviews/`)**: pollutes `git status` and the diff under review.
