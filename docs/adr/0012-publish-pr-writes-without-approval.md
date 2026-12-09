# ADR 0012: Publish PR writes without approval

**Date**: 2026-12-09\
**Status**: Accepted\
**Related**: [ADR 0004 (Ask the owner in the thread)](./0004-ask-the-owner-in-the-thread.md),
[ADR 0009 (Ask the owner only for their decisions)](./0009-ask-the-owner-only-for-their-decisions.md),
[ADR 0011 (Write to Linear without approval)](./0011-write-to-linear-without-approval.md)

## Context

The `pr` and `pr-feedback` skills asked the owner to approve each push, PR, reply and thread
resolution. The owner had already asked for the work, runs agents with full access, and approved
these prompts every time. ADR 0009 shows that such routine prompts teach the owner to approve
without reading. The owner can revert a push, edit or delete a reply, reopen a thread and change a
PR's status.

## Decision

Agents make every write a task needs without asking the owner: pushes, PR creates and edits, draft
status, stack links, replies, summary comments, thread resolutions and check reruns. The report
after the writes names each one with its link, so the owner sees what changed.

`pr` picks the PR's status itself: draft while anything is open, else ready, unless the owner named
one. `pr-feedback` sends all its writes in one plan.

Agents still ask before a write that drops someone else's work, such as a force-push over a commit
someone else wrote. Every force-push uses `--force-with-lease`. Agents still never merge or request
reviewers, and helper agents never push, publish or write to a tracker.

## Consequences

### Positive

- A PR task runs to the end without a prompt.
- The prompts left are choices only the owner can make.

### Negative

- A wrong push, reply or resolution reaches reviewers before the owner reads it, and the owner
  reverts it.
- A reply that disagrees with a reviewer goes out in the owner's name unread.
- `fyr pr feedback publish` keeps its `validated` mode and `fyr grant` keeps its record, though no
  skill uses them now.

## Alternatives considered

### Keep the approval only for disagreeing replies and body edits

Rejected because the owner approved these the same way as the rest, and an edit or a follow-up reply
undoes them.

### An up-front grant per task

Rejected because the owner would give the same grant at the start of every task, which is one more
routine prompt.
