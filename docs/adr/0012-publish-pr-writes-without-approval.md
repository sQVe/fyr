# ADR 0012: PR write approval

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

A comment speaks in the owner's name. Reviewers can read it before the owner can correct it.

## Decision

Agents make routine PR writes a task needs without asking. These include pushes, PR creates and
edits, draft status, stack links, standalone thread resolutions and check reruns. The report names
each write with its link.

For inline replies and top-level PR comments, the agent first decides whether to respond. It shows
the exact drafts, destinations and paired resolutions in the owner's thread. The owner explicitly
accepts those drafts before the agent sends them. A grant, code approval or agreement with a finding
does not authorize a comment. A revised plan with drafts needs a new acceptance. The agent holds
each paired resolution with its draft.

`pr` picks the PR's status itself: draft while anything is open, else ready, unless the owner named
one. `pr-feedback` can send all its writes in one plan. A plan with drafts waits for acceptance. Fyr
checks the plan digest in both publish modes. The agent checks that the owner accepted the drafts
before choosing the approved mode.

This covers fixes that touch CI workflows, lockfiles, dependency manifests or check scripts, and
fixes for comments from accounts without write access to the repository.

Agents still ask before a write the owner cannot revert or that drops someone else's work: a merge,
a release, a deleted branch or tag, or a force-push over another author's commit. A `full-send`
grant of [ADR 0004](./0004-ask-the-owner-in-the-thread.md) approves one merge. A force-push first
lists the commits it drops and leases the remote head it read. `pr-feedback` writes only to the
owner's own PRs and to PRs the owner names. Agents never request reviewers, and helper agents never
push, publish or write to a tracker.

## Consequences

### Positive

- Routine PR work can run without a prompt.
- The owner can review the words and destinations before a comment goes out in their name.

### Negative

- A wrong push or standalone resolution can reach reviewers before the owner reads it.
- Plans with drafts wait for the owner, including during a granted run.
- A pushed change to a workflow or a dependency runs in CI and notifies reviewers at once. A revert
  does not undo that run.

## Alternatives considered

### Keep the approval for fixes outside a safe set

Push fixes and "Fixed in `<sha>`" replies without approval only when no commit touches CI or
dependency files and each comment comes from an account with write access. Ask for the rest.
Rejected because the owner approved those prompts the same way, and a revert undoes the change.

### Keep the approval only for disagreeing replies and body edits

Rejected because the owner approved these the same way as the rest, and an edit or a follow-up reply
undoes them.

### An up-front grant per task

Rejected because the owner would give the same grant at the start of every task, which is one more
routine prompt.
