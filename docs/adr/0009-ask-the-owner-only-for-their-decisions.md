# ADR 0009: Ask the owner only for their decisions

**Date**: 2026-12-05\
**Status**: Accepted\
**Related**: [ADR 0004 (Ask the owner in the thread)](./0004-ask-the-owner-in-the-thread.md),
[ADR 0011 (Write to Linear without approval)](./0011-write-to-linear-without-approval.md),
[ADR 0012 (Publish PR writes without approval)](./0012-publish-pr-writes-without-approval.md)

## Context

The owner's attention is the scarcest part of the loop. When agents ask often, the owner learns to
take the recommended option without reading, and the prompts that matter get the same answer. In one
week of fyr sessions, the owner took the marked recommendation on 135 of 141 clear picks, and every
pick against it was a real design, scope or publish choice. Many prompts only asked whether to go on
with work the owner had already agreed to, or asked for a fact the agent could find.

People get used to a routine prompt, and that carries over to a rare one that looks like it. So a
prompt that matters must be rare, and must look different from routine ones.

## Decision

Agents ask the owner only for a decision that is theirs to make. The agent decides everything else,
writes included, and reports it. ADRs 0011 and 0012 drop the approval for Linear and PR writes.

### Three tiers

- **Act:** local, reversible work: edits, commits and rebases on local branches, local checks,
  research, review rounds inside the budget, and the next step of an agreed plan or skill chain.
- **Act and tell:** a reversible choice that the owner's earlier answers, the agreed design or the
  repository's rules settle. The agent takes its recommendation and lists it under "Decided without
  asking" with the alternative, so the owner can reverse it.
- **Ask:** a priority, preference, risk or cost only the owner can set, whose options lead to
  results others see or that cost real work to undo. Also a write the owner cannot revert or that
  drops someone else's work: a merge, a release, a deleted branch or tag, or a force-push over
  another author's commit.

A skill's offer, such as a huddle or a premortem, stays an offer. A choice the work does not depend
on waits for the next reply that needs the owner anyway, so it never stops the work alone.

### Review rounds stop on their own

The round budget and the growth stop end the review loop without asking for a grant. Past the third
round, agents fix only confirmed write-safety findings, up to a hard cap, and low findings, which
need no round. Every other finding stays open, and the PR report says how many it publishes unfixed.
The owner can still add rounds in their own words.

A fix of a low-harm finding that is not write safety needs no round. Triage and the focused checks
cover it. Rounds after the first found no high findings in 54 reports, and each low fix tended to
bring new low findings, so the loop ran until the budget ended. A low fix can still add a defect
that no reviewer sees.

## Consequences

### Positive

- The prompts left are ones the owner has a reason to read.
- Work no longer stalls between steps the owner already agreed to.

### Negative

- Some choices are made before the owner sees them, and a wrong one costs a revert.
- A PR can publish with confirmed findings that no further round fixed. The report names them.
- A long "Decided without asking" list can be skimmed like the prompts were.

## Alternatives considered

### Keep asking at every step

Rejected because the owner stopped reading routine prompts, which weakens the prompts that matter.

### An up-front grant for all publishing

Rejected because the owner would give the same grant at the start of every task. ADR 0012 drops the
approval for PR writes instead.

### A model-based approval classifier

Let a classifier approve writes, as Claude Code's auto mode does for commands. Rejected because the
skills are harness-neutral, and the owner reverts a wrong write instead.
