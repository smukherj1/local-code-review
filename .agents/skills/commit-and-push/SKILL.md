---
name: commit-and-push
description: >-
  Use this skill when the user asks to commit and push changes to remote main.
disable-model-invocation: true
---

# Commit and Push

Create a commit for the current changes with a brief commit message and push it to the remote `main` branch.

## Steps

1. Inspect `git status` and `git diff` (and any untracked files) to understand all changes being committed.
2. Stage all changes (`git add -A`) and create a commit with:
   - A concise, imperative subject line.
   - A very brief 2–3 line commit message body summarizing the changes.
3. Push the commit to `origin main` (`git push origin main`).
4. Report the commit hash, commit message, and push result.
