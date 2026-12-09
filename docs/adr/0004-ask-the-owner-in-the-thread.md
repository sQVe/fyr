# ADR 0004: Ask the owner in the thread

**Date**: 2026-12-02\
**Status**: Accepted\
**Related**: [ADR 0009 (Ask the owner only for their decisions)](./0009-ask-the-owner-only-for-their-decisions.md),
[ADR 0011 (Write to Linear without approval)](./0011-write-to-linear-without-approval.md)

## Context

Agents need the owner for two kinds of answer. A choice is a decision between options, such as a
design direction. An approval is consent to a write that others see or that is hard to undo, such as
publishing a PR. Linear writes need no approval, as ADR 0009's tiers say.

Tau asked both in a dialog that locked the agent's terminal pane until the owner came to it, and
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

### Approvals

An approval uses the harness's own question prompt, and the agent waits for the answer. It is tied
to the exact preview the owner saw, so a write that changes after the preview needs a new approval.
A repository can opt in to publishing PRs as ready, which removes that one approval there.

On a PR the owner wrote, `pr-feedback` can push validated fixes without approval. Each finding must
come from a bot or an account with write access to the PR's base repository. Each fix must address a
finding that `triage` marked Fixed. Fixes that touch workflows, check scripts or their configs,
dependency manifests or lockfiles still need approval, and so do fixes with a side effect the
reviewer would not expect. The full check must pass on the head with the fixes, and the push must be
a fast-forward. The exception also covers the "Fixed in `<sha>`" reply and resolution for each
thread whose every point those commits fix, and one rerun of a check that failed for a cause outside
the PR, on an unchanged head of the same PR. Previewing these validated fixes costs the owner time
and protects nothing. All other `pr-feedback` writes still need approval.

When a PR uploads screenshots or recordings, their links exist only after the upload. The owner
approves the text, the exact files and where each one goes. PR read-back then checks that the
published PR matches.

### Approval up front

After the trial slice shows that stale evidence gets caught, fyr offers an up-front grant in two
stages:

- **Stage one** approves publishing the task's PRs.
- **Stage two** also approves merging, only in repositories the owner opts in, and only through the
  host's auto-merge, so the repository's rules decide when the merge happens. Offer it only where
  those rules are strong.

The owner grants it in the chat, in their own words, at the start of a task. fyr records the words
and the scope. A grant never comes from a brief, and delegates never inherit it. It applies only
while PR read-back shows a passing check on the head and nothing unverified, and a complete review
report covers the head. Any miss falls back to asking.

## Consequences

### Positive

- The owner answers everything in one place, next to the work it concerns.
- What the owner approved is visible next to the write that follows.

### Negative

- An approval or a choice stops the agent until the owner answers in that thread.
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

### A blanket up-front grant

Approve publishing, merging and force-pushing for a whole task up front, as tstack's full send does.
Rejected because it overrides the repository's own rules and leaves the merge to an agent's
judgement.

### No approvals

Let agents publish PRs on their own. Rejected because PR writes are seen by others and are hard to
undo. Repositories that want this can still opt in to publishing as ready.
