# ADR 0013: Delegate implementation to a worker in the lead's family

**Date**: 2026-12-09\
**Status**: Accepted\
**Related**: [ADR 0002 (A harness-neutral CLI with skills)](./0002-a-harness-neutral-cli-with-skills.md),
[ADR 0003 (Guide agents, and check their claims)](./0003-guide-agents-and-check-their-claims.md)

## Context

Tau gave its lead a worker for implementation. fyr had no such path: `tdd` and `fix-bug` work in the
lead's own session, and no brief described an implementer. A lead that wanted to hand work over
wrote its prompt from scratch, so each handoff differed, and the lead often built everything itself.

The review finder runs the model family the lead is not. With a Claude lead, the finder runs Sol. An
implementer on Sol would put the review in the hands of the family that wrote the code.

## Decision

A `delegate` skill hands a bounded piece of agreed work to an implementer in its own checkout. The
implementer runs the lead's model family: Sonnet at high effort under a Claude lead, and Sol under a
GPT lead, with no fallback to the other family. Neon never implements, so a Gemini lead's
implementer runs Sonnet. The review finder runs a family the implementer is not, unless the owner
names the finder's model. When the finder falls back into the implementer's family, the review
report says it lost its independence.

Delegating is the lead's decision about who builds a piece, and TDD is how the piece gets built, so
the handoff is its own skill and the implementer follows `tdd`. The lead hands over a piece only
when it can name the outcome, the files the helper may change and a test that would reject a wrong
result. It keeps one-behavior pieces, design choices and bug diagnosis, because the brief and the
check cost more than that work.

The helper's checkout starts at the lead's last commit, so the lead commits first and pieces that
depend on each other run in order. The lead reads the diff, applies the commits and reruns the
focused checks on its own tree before it accepts the work. One failed piece gets one more helper,
and after that the lead fixes it.

## Consequences

### Positive

- Every handoff carries the same brief, report shape and checks.
- The worker runs a family the review finder does not, unless a finder fallback discloses otherwise.
- Under a Claude lead, Sonnet costs less than the lead for work that a clear brief bounds.

### Negative

- Each handoff costs a checkout setup, a brief and a diff read, so small pieces stay with the lead.
- A worker in the lead's family shares its blind spots. The review catches them, not the lead's
  check.

## Alternatives considered

### A Sol implementer on the size M row

Run the worker on Sol through the size row. Rejected because Sol is the review finder for a Claude
lead, so the finder would review its own family's code.

### A handoff step inside `tdd`

Put the decision before the first `tdd` step, with the brief in its folder. Rejected because it ties
who builds a piece to how it gets built, and every lead would read the handoff text on each cycle.

### A shared checkout for pieces in sequence

Run a helper in the lead's checkout to skip the setup. Rejected because nothing stops the lead from
editing the same files, and a stopped helper leaves partial changes in the lead's tree.

### Keep building inline

Leave all implementation to the lead. Rejected because it uses the lead's most expensive model and
context for work that a brief can bound.
