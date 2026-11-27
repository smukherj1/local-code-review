# lcr never modifies the working tree or repository history

lcr only reads code and writes its own review data. It has no stage, unstage, discard, commit or edit actions, and it does not apply suggestions. Every code change comes from the Author (or the human in their own editor). This makes it safe to leave lcr running while an agent is actively editing, and it keeps a single, clear owner for each change. Adding a "Stage" or "Apply" button looks like an obvious improvement but would break this guarantee.
