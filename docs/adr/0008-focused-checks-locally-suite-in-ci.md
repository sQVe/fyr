# ADR 0008: Run focused checks locally and leave the suite to CI

**Date**: 2026-12-04\
**Status**: Accepted\
**Related**: [ADR 0001 (Run the full check before each commit)](./0001-full-check-before-each-commit.md),
[ADR 0003 (Guide agents, and check their claims)](./0003-guide-agents-and-check-their-claims.md)

## Context

Fyr's skills run in every repository the owner works in, not only in Fyr. In a large repository the
full check takes minutes, and the test suite is most of that time. Several agents in separate
worktrees run it at once and slow the whole machine. Most of its local failures came from the
environment, such as expired credentials, port clashes and killed runs, not from the change. CI runs
the suite on every pushed head anyway, with more checks than the local one.

A repository can also forbid local commands. Platform's check calls a test command that needs cloud
access, and its `AGENTS.md` reserves that command for CI.

## Decision

Fyr's skills run focused checks locally and leave the whole test suite to CI.

### What runs where

- While an agent writes code, and when it fixes review findings, it runs the focused checks: lint
  and format of the changed files, typecheck of the changed packages, and the affected tests.
- Before a push, the `pr` and `pr-feedback` skills run the static check and the affected tests. They
  run the full check only when CI will not run the suite on that head, such as a draft PR that the
  test job skips, or when the change touches the lockfile, tool versions or shared config.
- Mutation testing runs once in `tdd`, on the lines the branch changed. CI also runs
  `@sqve/mutation` in changed mode against the pull request base and reports survivors in the job
  summary. This job is advisory: surviving mutants do not fail it, and it is not a required check.
- The agent that receives a helper's work reruns the focused checks on the tree it got back.

### Where commands come from

The skills name checks by role, and the agent finds each command in the repository's `AGENTS.md`, or
else in the project's runner scripts. A command the repository forbids never runs, and neither does
a script that calls it, such as a check script that calls a forbidden test script. The skill runs
what is allowed and reports the rest as unverified. A check the repository requires runs as it says.
Fyr's own `AGENTS.md` requires its full check, which takes seconds, so nothing changes for Fyr
itself.

A check counts as "could not run" only when its output shows an outside cause. Any other failure is
a failure.

### Tests against the merge base

Fyr no longer runs a branch's new and changed tests against the source at the merge base. `tdd`'s
red step shows that each new test fails without its change, and mutation testing on the changed
lines shows that the tests notice when that code changes.

## Consequences

### Positive

- A large repository runs its test suite once per pushed head, in CI, instead of several times per
  task on the machine.
- The rules work in any repository with no setup, because they read commands the repository already
  names.

### Negative

- A failure that only the suite shows reaches CI before anyone sees it, and a CI round trip is
  slower than a local run.
- A draft PR or a lockfile change in a repository that forbids its local suite stays unverified
  until CI runs on a ready head.
- An agent reads CI conditions and script names, and can misread them.

## Alternatives considered

### Run the full check before every push

Keep the full check as the local proof of done. Rejected because in a large repository it costs
minutes per run, mostly reports environment failures, and still does not predict a CI pass.

### Save and reuse check records

Run checks through a `fyr check` command that saves results by tree, so reruns are skipped. Rejected
because the remaining local checks take seconds, so a rerun costs about what a lookup saves, and a
fresh copy per run loses a large repository's build and test caches.

### Name the commands in `stomme.toml`

Read the static and full commands from a config key. Rejected because repositories without stomme,
such as Platform, would get nothing, while their `AGENTS.md` and scripts already name the commands.
