# ADR 0004: Ask the owner in the thread

**Date**: 2026-12-02\
**Status**: Accepted\
**Related**: [ADR 0009 (Ask the owner only for their decisions)](./0009-ask-the-owner-only-for-their-decisions.md),
[ADR 0011 (Write to Linear without approval)](./0011-write-to-linear-without-approval.md),
[ADR 0012 (PR write approval)](./0012-publish-pr-writes-without-approval.md)

## Context

Agents need the owner for choices such as a design direction. ADRs 0011 and 0012 say which writes
need approval.

Tau asked choices in a dialog that locked the agent's terminal pane until the owner came to it, and
dialogs often waited for hours. The owner now runs agents in T3 Code, which shows every thread that
waits for an answer, and a waiting thread blocks no other thread. A second place for questions would
split the owner's attention without unblocking anything.

## Decision

Agents ask the owner in the thread where the work runs, never in a separate inbox. ADR 0009 decides
when to ask at all.

### Choices

A choice the work depends on uses the harness's question prompt, with the options, the agent's
recommendation and what each option changes. T3 marks a thread with an open prompt as waiting for
input, so the owner sees which threads need them. An open prompt blocks only its own thread.

When the harness has no question prompt, or the answer is a value with no options or a manual step,
the agent ends its turn with the choice as text instead. A delegate never asks the owner. It reports
the choice to the agent that started it.

### A write that drops someone else's work

Before a write that drops someone else's work, such as a force-push over their commit, the agent
asks with the question prompt like a choice, and leads with that effect in plain words.

### Approval up front

The owner can start a task with "full stop" or "full send", and the agent then finishes it without
asking. `full-stop` ends at a ready pull request, and `full-send` merges it. Where the agent would
ask, it stops and reports the choice as the blocker.

The words are the grant. The owner still approves each PR comment draft. `fyr grant` records the
grant for one task on one branch, up to the ceiling that the owner set for the clone, as ADR 0002
describes. A brief, a helper or a schedule that an agent made never carries one. A schedule that the
owner wrote may grant `full-stop`, never `full-send`. `fyr pr merge`, not the agent's judgment,
decides whether the head may merge.

A handover identifies where to look for the owner's words. It cannot grant anything by itself.
Thread IDs are local to an environment. For each cross-host hop, the harness must verify which peer
and thread sent that message. A thread link or an unverified sender header cannot establish that
fact. If either host lacks the evidence, the trace stops.

An authenticated choice answers the question asked. The agent wrote the question and option labels,
so neither can supply a grant. Only text the harness separately identifies as written by the owner
can supply those words. A server-generated transcript alone cannot do that.

The agent starts the grant right before its first publish, because a grant expires after 90 minutes
and the reviews before it can take longer.

## Consequences

### Positive

- The owner answers everything in one place, next to the work it concerns.
- A task can run to a ready or merged pull request with nobody watching.

### Negative

- A choice stops the agent until the owner answers in that thread.
- An agent stops at a choice even when it has other work it could do meanwhile.
- Questions from agents outside T3 land in whatever terminal runs them, with no shared view.

## Alternatives considered

### Choices as text at the end of the turn

End the turn with the choices as text and let the owner answer in a reply. Rejected because T3 shows
such a thread as finished, not as waiting for input. The owner then has to open each thread to find
the ones that need them. The text form stays as the fallback described above.

### Choices in the Plannotator Inbox

Send choices to the Plannotator Inbox, where the agent keeps working and the answer wakes it.
Deferred because T3 already shows every waiting thread, and two places to answer cost more than the
work an agent saves by not stopping. Revisit if agents often run outside T3.

### An up-front grant that skips the gate

Let the owner's words alone approve the merge, as tstack's full send does. Rejected because it
overrides the repository's own rules and leaves the merge to an agent's judgment.
