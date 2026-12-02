# ADR 0003: Guide agents, and check their claims

**Date**: 2026-12-02\
**Status**: Accepted\
**Related**: [ADR 0002 (A harness-neutral CLI with skills)](./0002-a-harness-neutral-cli-with-skills.md)

## Context

Tau enforced its workflow with guards that refused commands and reports. Over 90 days the guards
cost more than they caught. The commit guard fired hundreds of times and kept rising, the commit
tool was a top source of errors and complaints, and the question gate asked thousands of times to
decide a few dozen. The owner had already decided that Tau should guide rather than enforce.

One refusal was different. Tau refused an editing worker's report when no passing full check existed
for the worker's tree, and that happened in about one in twenty recent worker sessions. Under T3 a
delegating agent receives only the worker's final message, so without that check a false "done" goes
unnoticed.

## Decision

fyr guides agents with skills and rules, and the agent that receives work checks the claims made
about it against saved evidence.

### Guidance

fyr adds no guard that refuses an agent's command or report. Skills say what to do and what evidence
to keep. Destructive commands stay blocked by an existing safety package, which fyr installs for
every harness it packages, Pi included.

### Checks on the receiving side

- **The full check:** each run is saved as a record of the exact tree and command. `fyr check`
  reuses a passing record when nothing has changed, and a newer failure beats an older pass. The
  receiving agent asks fyr what passed on the tree it got back, instead of trusting the message.
- **Reviews:** a review records the tree it saw. fyr tells whether that review still matches the
  code, and whether the reviews together cover the whole PR range.
- **Publishing:** after a PR is published, fyr reads it back and compares it with what was intended,
  and with the trees the check and review saw.

Workers still finish and report freely, failures included. fyr tells the receiver which claims the
evidence supports.

## Consequences

### Positive

- No agent is blocked mid-task by a guard it must route around.
- A false "done" is caught by whoever relies on it, in every harness.
- Passing checks are reused across worktrees instead of rerun.

### Negative

- The check happens after the work, so a worker can waste a run before anyone notices.
- The receiving agent must remember to ask. Skills and role briefs carry that step, but nothing
  forces it.

## Alternatives considered

### Port Tau's guards as harness hooks

Rebuild the commit, report and question guards as hooks. Rejected because hooks exist only in some
harnesses, and the guards' cost already outweighed what they caught.

### Trust the worker's message

Accept a delegate's report as it is. Rejected because about one in twenty recent worker sessions
reported without a passing check for its tree.
