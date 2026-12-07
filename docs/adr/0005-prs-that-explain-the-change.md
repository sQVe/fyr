# ADR 0005: PRs that explain the change

**Date**: 2026-12-02\
**Status**: Accepted\
**Related**: [ADR 0003 (Guide agents, and check their claims)](./0003-guide-agents-and-check-their-claims.md),
[ADR 0004 (Ask the owner in the thread)](./0004-ask-the-owner-in-the-thread.md)

## Context

The owner reviews PRs that agents wrote, often away from the code. Agents tend to write a PR as the
story of how they got there: what they tried, what failed and what they found along the way. That
buries the change. The owner needs the change, why it is right, and proof that it works.

## Decision

A PR explains the change as it stands, not the work that led to it.

### The body

- **Lead:** one or two bold sentences that say what changes for whom. A reader can stop after them.
- **What and why:** why this is the fix. A short paragraph, no history.
- **Proof:** the command, test or demo that shows it works, with its result on the head commit.
- **Not verified:** what the reviewer must check by hand: a behavior or case of the change that no
  proof covers, a check that failed or did not run, and a known defect the PR leaves in. Leave it
  out when empty.

How the agent worked, such as skipped skills, review rounds and model choices, stays out of the
body. The owner sees it in the preview before publishing.

Attempts that were dropped, dead ends and the order of the work stay out of the body. A rejected
approach appears only when a reviewer would otherwise ask for it, in one sentence with the reason.

### Proof that fits the change

A bug fix shows a test that failed before the fix and passes after. A screen change shows before and
after screenshots. An interaction gets one short, silent recording from a scripted run that checks
each step, so a receiving agent can trust the checks rather than the clip. For a CLI or library, the
command and its output are enough.

### Media

Small screenshots and clips are uploaded into the PR, where they stay private to the repository.
Long logs stay as files from the CI run, linked from the body. Nothing is committed to the branch
only to show it in the PR. A voice-over is added only when the owner asks, and for work repositories
it is made on the owner's machine.

### What fyr owns

Skills hold the PR template and how to capture proof. fyr's code checks only the published PR.

The PR title and body rules live in one file next to the `pr` skill. T3 Code's create PR UI writes
PRs with its own model call, so `pnpm run t3:sync-writing-style` copies that file into T3's custom
writing instructions. T3 uses one instruction string for commits and PRs, and its writer cannot run
checks, so the copy adds a commit rule and limits proof to checks the thread shows.

## Consequences

### Positive

- The owner reads the change and its proof in a minute, without the history.
- Proof names its commit, so stale proof is visible when the head moves.

### Negative

- Context from the work, such as why an obvious approach failed, is lost unless the agent judges it
  worth one sentence.
- Scripted recordings take more work than a screen capture.

## Alternatives considered

### A full account of the work

Describe the investigation and every attempt, so a reviewer can follow the reasoning. Rejected
because the owner reviews the change, not the path, and the story hides what matters. The commits
and the agent's thread keep the history for anyone who needs it.

### Media committed to the branch

Store screenshots and clips in the repository. Rejected because one-off binaries bloat the branch
and its history.
