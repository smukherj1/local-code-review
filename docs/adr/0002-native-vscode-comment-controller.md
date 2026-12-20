# Use VS Code's native CommentController instead of a custom UI

Inline review attaches directly to VS Code's built-in `CommentController` on workspace `file:` (`after`) and `git:` (`before`) documents, and cross-file navigation uses the built-in Comments panel. We chose this over maintaining a standalone web UI or custom VS Code webview/sidebar so reviewers comment directly inside the Source Control diff they already use, with no duplicate diff renderer, syntax highlighter, or navigation tree to build and maintain.

## Considered Options

- **Standalone local web UI**: duplicates editor diff viewing, requires launching a browser and server, and splits the reviewer's context away from their IDE.
- **Custom VS Code webview or sidebar tree**: reimplements native inline commenting and cross-file filtering that VS Code already provides.

## Consequences

- The extension must declare `extensionKind: ["workspace"]` so it executes where the repository and `<git-dir>` live in Remote-SSH, WSL, and Dev Containers.
- Commenting on `before` lines depends on the `git:` URI format emitted by VS Code's built-in Git extension, which must be verified for unstaged, staged, and deleted files.
