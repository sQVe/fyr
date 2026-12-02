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

## Consequences

### Positive

- Choices wait without blocking work, and the owner answers them in one place.
- What the owner approved is visible next to the write that follows.

### Negative

- An approval stops the agent until the owner answers in that thread.
- The owner looks in two places: the Inbox for choices, and the chat for approvals.

## Alternatives considered

### Approvals in the Inbox

Treat an answer on an Inbox card as approval. Rejected because the answer is not tied to the exact
preview, and the owner's Plannotator design already rules it out.

### No approvals

Let agents publish and write tickets on their own. Rejected because these writes are seen by others
and are hard to undo. Repositories that want this can still opt in to publishing as ready.
