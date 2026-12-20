# Store review comments in a shared JSON file inside `<git-dir>`

The VS Code extension and the `lcr` CLI communicate exclusively through `<git-dir>/lcr/comments.json`, written via atomic temp-file + `rename` and observed by the extension with Node's `fs.watch`, rather than through an HTTP server, SQLite database, or per-user data directory. This eliminates daemon lifecycle management, auth tokens, and localhost networking while keeping review state git-clean, worktree-isolated, sandbox-friendly, and Remote-SSH compatible. As before, `lcr` never modifies the working tree, the git index, refs, or the object store—it only reads git metadata (`git rev-parse`) and writes its own `lcr/` subdirectory inside `<git-dir>`.

## Considered Options

- **Local HTTP server + SQLite in `$XDG_DATA_HOME`**: requires starting/stopping a daemon, managing bearer tokens and ports, and breaks in agent sandboxes that disallow localhost networking or home-directory access.
- **File inside the working tree**: pollutes `git status` and risks accidental commits.

## Consequences

- Because VS Code's built-in file watcher ignores `.git` by default, the extension must watch `<git-dir>/lcr/` directly with Node's `fs.watch` (debounced).
- Other editors can integrate with `lcr` by reading and writing the same JSON contract without needing an HTTP API.
