# ADR 0004: Approvals in the chat, choices in the Inbox

**Date**: 2026-12-02\
**Status**: Accepted

## Context

Agents need the owner for two kinds of answer. A choice is a decision between options, such as a
design direction. An approval is consent to a write that others see or that is hard to undo, such as
publishing a PR or creating Linear tickets.

Tau asked both in a dialog in the agent's pane, and the dialog blocked the session until the owner
came to that pane. Dialogs often waited for hours. The owner now reads agents' questions in the
Plannotator Inbox, where a question blocks nothing and the answer wakes the asking agent. T3 runs
agents without Tau's dialog. A reply in the Inbox is detached from the exact preview it answers, so
it cannot show what was approved.

## Decision

Choices go to the Plannotator Inbox. Approvals happen in the chat, through the harness's own
question prompt, and the agent waits for the answer.

An Inbox answer never counts as an approval. An approval is tied to the exact preview the owner saw,
so a write that changes after the preview needs a new approval. A repository can opt in to
publishing PRs as ready, which removes that one approval there.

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
and the scope. A grant never comes from the Inbox or a brief, delegates never inherit it, and it
never covers Linear writes. It applies only while PR read-back shows a passing check on the head,
fresh review coverage and nothing unverified. Any miss falls back to asking.

## Consequences

### Positive

- Choices wait without blocking work, and the owner answers them in one place.
- What the owner approved is visible next to the write that follows.

### Negative

- An approval stops the agent until the owner answers in that thread.
- The owner looks in two places: the Inbox for choices, and the chat for approvals.
- A merge under an up-front grant is only as safe as the repository's branch rules, because fyr
  cannot stop an agent.

## Alternatives considered

### Approvals in the Inbox

Treat an answer on an Inbox card as approval. Rejected because the answer is not tied to the exact
preview, and the owner's Plannotator design already rules it out.

### A blanket up-front grant

Approve publishing, merging and force-pushing for a whole task up front, as tstack's full send does.
Rejected because it overrides the repository's own rules and leaves the merge to an agent's
judgement.

### No approvals

Let agents publish and write tickets on their own. Rejected because these writes are seen by others
and are hard to undo. Repositories that want this can still opt in to publishing as ready.
