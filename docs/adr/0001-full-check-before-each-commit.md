# ADR 0001: Run the full check before each commit

**Date**: 2026-12-02\
**Status**: Accepted

## Context

Several coding agents work in this repository, each in its own worktree, and they run under
different harnesses. A check that lives in one harness, such as a Claude Code hook, does not run for
the others. CI runs the full check, but only after a push, so a failure there costs a round trip and
leaves a broken commit in the branch.

## Decision

A git pre-commit hook runs `pnpm run check` through `mise exec`, so every commit passes the same
full check CI runs, whoever makes it.

Git runs the hook for every harness and for a person at the terminal alike. `mise exec` runs the
check with the tool versions that `mise.toml` pins, even in a shell that has not activated mise.
Vite+ installs the hook dispatcher, as in our other TypeScript projects, and `pnpm install` sets it
up through the `prepare` script, so a fresh worktree needs no extra step.

The check runs on what the commit will contain. When the working tree has unstaged or untracked
changes, the hook copies the staged files to a temporary folder that shares the repository's
`node_modules` and runs the check there, so an unstaged fix or an untracked file cannot hide a
broken commit.

## Consequences

### Positive

- A commit cannot leave the repository failing its own check.
- Agents learn of a failure at commit time, in the worktree that caused it.

### Negative

- Each commit waits for the full check, which grows with the test suite.
- `git commit --no-verify` skips the hook, so CI stays the final gate.

## Alternatives considered

### Check only staged files

Run style and format checks on staged files, as Tau does with `vp staged`. Rejected because it skips
the type check, the tests, and `stomme check`, which catch most broken commits.

### A harness hook

Run the check from a Claude Code Stop or PreToolUse hook. Rejected because it covers one harness
only, and agents here also run under Codex and Pi.
