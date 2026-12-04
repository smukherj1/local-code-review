# Local Code Review

A locally-run tool for a person to review uncommitted code changes in their repository and iterate on them with a coding agent through comment threads.

## Language

### Participants

**Reviewer**:
A participant — human or agent — who gives feedback on the changes by opening Threads.
_Avoid_: User, human (as a role name)

**Author**:
A participant — usually a coding agent — who responds to Threads and changes the code accordingly.
_Avoid_: Agent (as a role name), assistant, implementer

### Scope

**Workspace**:
The single directory a running server watches; everything reviewed belongs to exactly one Workspace.
_Avoid_: Session, project, repo (when meaning the watched directory)

**Review**:
An ongoing conversation between Reviewers and Authors about the current changes in a Workspace; a Workspace has at most one active Review.
_Avoid_: Session, PR, changeset

**Completed Review**:
A Review a human Reviewer has explicitly ended; it is kept as read-only history.
_Avoid_: Closed review, archived review

**Base**:
The commit the Review's diff is measured against, pinned when the Review starts; in a repo with no commits, the empty tree.
_Avoid_: HEAD (it may diverge from HEAD), target

### Conversation

**Thread**:
A conversation within a Review, attached either to a line range in a file or to the Workspace as a whole.
_Avoid_: Conversation, discussion

**Line Thread**:
A Thread attached to a specific line or range of lines in any file of the Workspace, changed or not.
_Avoid_: Inline comment, code comment

**Outdated**:
A flag on a Line Thread whose original lines can no longer be located in the current code; independent of the Thread's status.
_Avoid_: Stale, orphaned, detached

**Workspace Thread**:
A Thread not attached to any file, about the changes overall; a Review may have many.
_Avoid_: General comment, overall thread, review summary

**Comment**:
A single message in a Thread, authored by a human or an agent.
_Avoid_: Reply (as a distinct type), note, message

**Draft**:
A Comment a Reviewer has written, or a resolve or reopen they have chosen, that is not yet sent; no other participant can see it.
_Avoid_: Pending comment, unsent comment

**Submission**:
The act of sending all of a Reviewer's current Drafts as one batch, and the batch itself, which the future Since last Submission view compares against.
_Avoid_: Round, send, batch

### Thread status

**Open**:
A Thread whose conversation is still in progress.
_Avoid_: Active, unresolved (as a status name), pending

**Resolved**:
A Thread a participant has concluded; any participant may resolve it and any participant may reopen it.
_Avoid_: Closed, completed, addressed, done

**Waiting on**:
The role that must act next on an Open Thread, derived from its latest submitted Comment: the Author if a Reviewer wrote it, the Reviewer if an Author wrote it. Resolving and reopening never count.
_Avoid_: Assigned to, owner, blocked on

**To-do list**:
The Open Threads in the active Review that are waiting on a given participant; an Author's to-do list is what it works through.
_Avoid_: Inbox, queue, pending (as a noun)
