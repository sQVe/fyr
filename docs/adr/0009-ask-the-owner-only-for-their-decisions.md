# ADR 0009: Ask the owner only for their decisions

**Date**: 2026-12-05\
**Status**: Accepted\
**Related**: [ADR 0004 (Ask the owner in the thread)](./0004-ask-the-owner-in-the-thread.md),
[ADR 0011 (Write to Linear without approval)](./0011-write-to-linear-without-approval.md),
[ADR 0012 (PR write approval)](./0012-publish-pr-writes-without-approval.md)

## Context

The owner's attention is the scarcest part of the loop. When agents ask often, the owner learns to
take the recommended option without reading, and the prompts that matter get the same answer. In one
week of fyr sessions, the owner took the marked recommendation on 135 of 141 clear picks, and every
pick against it was a real design, scope or publish choice. Many prompts only asked whether to go on
with work the owner had already agreed to, or asked for a fact the agent could find.

People get used to a routine prompt, and that carries over to a rare one that looks like it. So a
prompt that matters must be rare, and must look different from routine ones.

## Decision

Agents ask the owner only for a decision that is theirs to make. The agent decides everything else
and reports it. ADRs 0011 and 0012 say which writes need approval.

### Three tiers

- **Act:** local, reversible work: edits, commits and rebases on local branches, local checks,
  research, review rounds inside the limit, and the next step of an agreed plan or skill chain.
- **Act and tell:** a reversible choice that the owner's earlier answers, the agreed design or the
  repository's rules settle. The agent takes its recommendation and lists it under "Decided without
  asking" with the alternative, so the owner can reverse it. The size of the work is such a choice:
  it decides whether the agent designs, plans slices or builds at once.
- **Ask:** a priority, preference, risk or cost only the owner can set, whose options lead to
  results others see or that cost real work to undo. Also PR comment drafts and writes the owner
  cannot revert or that drops someone else's work: a merge, a release, a deleted branch or tag, or a
  force-push over another author's commit.

A skill's offer, such as a huddle or a premortem, stays an offer. A choice the work does not depend
on waits for the next reply that needs the owner anyway, so it never stops the work alone.

### Review rounds stop on their own

A PR gets one full review, then at most two checks that read only the fixes. A risky change also
gets a second full review. The count never resets, so the loop ends without asking for a grant. The
owner can still add rounds in their own words.

Every fix gets a check, also one for a low-harm finding. In one PR a commit that fixed only low
findings wrote the lines behind two medium defects, and fixes of lows beside a medium fix wrote new
defects too. So a low finding without the write-safety tag is never fixed in the change. It becomes
a follow-up ticket, saved as deferred, and a deferred finding never blocks a merge. An existing
problem also becomes a ticket, because a fix for it grows the change. When no check is left, agents
fix nothing more. What the change added and is still open above low harm blocks the PR, which stays
a draft. An existing problem blocks only when it is a high write-safety one.

## Consequences

### Positive

- The prompts left are ones the owner has a reason to read.
- Work no longer stalls between steps the owner already agreed to.

### Negative

- Some choices are made before the owner sees them, and a wrong one costs a revert.
- A PR can publish with confirmed findings that no further round fixed. It is a draft when one is
  above low harm, and the report names them all.
- Low findings and existing problems turn into tickets that someone must sort.
- A long "Decided without asking" list can be skimmed like the prompts were.

## Alternatives considered

### Keep asking at every step

Rejected because the owner stopped reading routine prompts, which weakens the prompts that matter.

### An up-front grant for all publishing

Rejected because the owner would give the same grant at the start of every task. ADR 0012 keeps
approval for PR comment drafts.

### A model-based approval classifier

Let a classifier approve writes, as Claude Code's auto mode does for commands. Rejected because the
skills are harness-neutral, and the owner reverts a wrong write instead.
