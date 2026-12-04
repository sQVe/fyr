# ADR 0006: Leave findings on others' changes to their author

**Date**: 2026-12-04\
**Status**: Accepted\
**Related**: [ADR 0004 (Ask the owner in the thread)](./0004-ask-the-owner-in-the-thread.md)

## Context

The owner reviews teammates' pull requests as well as their own work. A review that assumes the
owner wrote the change offers fixes for code the owner should not edit, and it puts the author's
design choices to the owner as decisions. The owner then has to point out whose change it is before
the findings become useful.

Who wrote a change decides what a finding is for. On the owner's change, a finding is work to do. On
someone else's change, it is something to tell the author.

## Decision

A review records who wrote the change, and on someone else's change it turns findings into comments
for the author instead of work for the owner.

The review compares the PR author with the signed-in user, or the commit authors with the local git
user when there is no PR. A change counts as the owner's only when every commit is theirs, so a
teammate's PR the owner pushed to stays the teammate's.

On someone else's change, the report phrases fixes as suggestions and open questions as questions to
the author. The review offers to draft comments to the author. On a PR, the comments the owner picks
go into a pending review with no summary and no verdict. Only the owner sees a pending review, so it
needs no separate approval, and the owner reads, edits and submits it as their own review. The agent
never submits it. Triage refuses a change the owner did not write, because it edits code.

## Consequences

### Positive

- The owner gets comments ready to send instead of a plan to fix someone else's code.
- The review the author sees comes from the owner, in the owner's words and with their verdict.
- Triage cannot edit a teammate's branch by mistake.

### Negative

- Authorship comes from git and GitHub identities, so a mismatched `user.email` or an unsigned `gh`
  makes the owner's own change look like someone else's.
- When the owner takes over a teammate's PR, they must say so before triage will act on it.

## Alternatives considered

### Post the comments as a submitted review

Submit the drafted comments after the owner approves them. Rejected because the author then sees the
agent's wording as the owner's review, and the owner cannot add their own summary or verdict.

### Ask the owner whose change it is

Ask at the start of every review. Rejected because the answer is almost always in git or GitHub, and
the question would interrupt every review of the owner's own work.

### Keep reviews author-blind

Let the owner say when a change is not theirs. Rejected because the review then frames every finding
as the owner's work, and the owner corrects it after the report instead of before.
