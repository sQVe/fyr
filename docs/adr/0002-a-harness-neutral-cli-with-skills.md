# ADR 0002: A harness-neutral CLI with skills

**Date**: 2026-12-02\
**Status**: Accepted\
**Related**: [ADR 0003 (Guide agents, and check their claims)](./0003-guide-agents-and-check-their-claims.md)

## Context

fyr replaces Tau, a set of Pi extensions that ran a lead, an architect and workers in terminal
panes. Most of Tau's code ran that orchestration: worker launch, handover, deadlines, dialogs and
pane management. That part also drew the owner's sharpest complaints. The owner now runs agents in
T3 Code, which provides threads, worktrees, delegation across Claude, Codex and Pi, and PR tools.
Questions and handovers go to the Plannotator Inbox and Board.

fyr must work under every harness the owner uses: Claude Code, Codex and Pi today, and possibly Rex
later, which offers none of T3's orchestration. A study of Tau's 90-day history showed that its
lasting value was in workflow knowledge and in a few checks, not in orchestration. The workflow
knowledge covers reviews, PRs, tickets and TDD. The checks are the full-check records and review
coverage.

## Decision

fyr is a TypeScript CLI with a `fyr mcp` server over it. Skills and short rules carry the workflow,
and each harness gets a thin package that installs them.

### What is code

Code holds only what text cannot guarantee:

- the full check, with its records and reuse;
- review capture, freshness and coverage;
- PR read-back;
- resumable Linear slice writes.

Everything else is a skill, a rule, or a short brief per role. The brief names the role's model,
tools, skills and required evidence.

### What fyr does not do

fyr does not orchestrate. It never starts agents, manages panes or delivers messages between them.
The harness does that, and fyr's core never calls a harness's tools directly. Routing to T3 lives in
skill and brief text that a different harness can replace.

### Packaging

Skills use the `SKILL.md` format that Claude Code, Codex and Pi all load. Rules that every harness
must follow go in `AGENTS.md` links. Harness-only features, such as Claude Code path-scoped rules,
are extras on top of that base, never the only path.

## Consequences

### Positive

- One set of skills and checks works in every harness, and a harness change touches only routing
  text.
- fyr keeps a few thousand lines of code where Tau had tens of thousands.
- Skills improve as text, without a release of tooling.

### Negative

- fyr cannot force an agent to load a skill or call a tool. Skill descriptions must route well,
  because agents, not the owner, load most skills.
- Behavior Tau gave every worker through its profiles must now travel in each delegation brief.
- Pi-only features such as batched tool calls are lost, and each harness gets only what it supports
  natively.

## Alternatives considered

### Trim Tau in place

Keep Tau and cut its orchestration. Rejected because Tau is built on Pi extension APIs throughout,
so it cannot run under Claude Code or Codex, and its documents would keep steering agents towards
the pane-based design.

### An MCP server only

Expose all of fyr as MCP tools. Rejected because agents decide whether to call a tool, so MCP alone
cannot carry procedures, and skills already work in every harness.

### A Claude Code plugin only

Build fyr as hooks and skills for Claude Code. Rejected because most delegated work runs on Codex
and on Morph through Pi, which would get none of it.
