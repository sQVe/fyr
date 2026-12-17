# ADR 0011: Write to Linear without approval

**Date**: 2026-12-09\
**Status**: Accepted\
**Related**: [ADR 0004 (Ask the owner in the thread)](./0004-ask-the-owner-in-the-thread.md),
[ADR 0009 (Ask the owner only for their decisions)](./0009-ask-the-owner-only-for-their-decisions.md),
[ADR 0012 (PR write approval)](./0012-publish-pr-writes-without-approval.md)

## Context

Agents file and edit Linear tickets for the owner: new tickets, bugs, follow-ups, slice plans,
relations and comments. Each write waited for the owner to approve a preview of it. The owner had
already asked for the tickets, so the prompt only repeated a decision they had made. ADR 0009 shows
that routine prompts teach the owner to approve without reading, which weakens the prompts that
matter.

A Linear write is easy to undo. The owner can edit, cancel or delete a ticket, and remove a
relation, in Linear itself.

## Decision

Agents write to Linear without asking the owner for approval. The `tickets` skill still reads the
tickets it touches, searches for duplicates and checks relations for cycles before it writes. The
report after the writes names every write, with the identifier and URL of each created or changed
ticket, so the owner sees what changed.

The owner still decides what to file. `slice` shows its plan and asks before filing unless the owner
asked for tickets. `triage` files a follow-up for a low finding or an existing problem that it
leaves unfixed, because the owner chose that for every review, and offers any other ticket. Agents
still ask for a team, project, parent or label they cannot find, except `triage`, which notes the
follow-up as not filed instead, so an unattended run does not stop on it. Agents change a ticket's
status only when the owner asks. Helper agents never write to Linear.

## Consequences

### Positive

- Filing a ticket the owner asked for no longer stops the thread.

### Negative

- A wrong ticket, body or relation reaches Linear before the owner reads it, and the owner fixes it
  there.
- Team members who follow the project see the write before the owner does.

## Alternatives considered

### Keep the approval for every Linear write

Rejected because the owner already chose to file, and a write they can undo in Linear does not need
a second answer.

### Skip approval only for single tickets

Keep the preview for slice plans and other batches. Rejected because a batch is undone the same way
as one ticket, and the slice plan already shows its layout when the owner did not ask for tickets.
