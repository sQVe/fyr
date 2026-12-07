---
name: nightly
description: >-
  Pick up to three small open tickets from the backlog, fix each in its own helper, and report the
  results in one thread. Use it when a scheduled run or the owner asks for the nightly ticket run.
---

# Nightly

## When to use

Use this skill when a scheduled task or the owner starts the nightly run. The run takes small
tickets the owner filed for later, so filing a ticket is enough to get it fixed.

## Hard rules

- Take at most 3 tickets per run, and at most 1 per repository.
- Take tickets only from the Linear team `ME`, and only for a repository that has a project in the
  harness on this machine.
- Make no Linear write. The PR names the ticket ID, and Linear links it from there.
- Never merge. Publish only as the publishing rules allow at the time of the run.
- When a ticket is unclear or needs a design choice, skip it. Never guess the owner's intent.

## Procedure

1. Read the ledger at `~/.local/state/fyr/nightly.json`. It is a JSON object keyed by ticket ID.
   Each entry holds the date, the verdict (`taken` or `too-big`) and a one-line reason. Treat a
   missing file as an empty ledger.

2. List the candidates with
   `linear issue query --team ME --state backlog --state unstarted --limit all --json`. Drop each
   ticket that:
   - is in the ledger;
   - has the label `human`, `hitl` or `agent-ticket`;
   - is assigned to someone other than the owner;
   - has sub-tickets, or is blocked by an open ticket;
   - belongs to a Linear project with no matching repository on this machine.

3. For each repository left, list its open PRs with `gh pr list --state open --search "<id>"`, and
   drop each ticket that an open PR names.

4. Read each remaining ticket with `linear issue view <id>`, until 3 tickets pass. A ticket passes
   when it asks for one clear fix or chore, the change likely stays in one area of the code, and it
   leaves no design question open. Record each failed ticket in the ledger as `too-big`, with the
   reason. Keep at most 1 passing ticket per repository.

5. When no ticket passes, post "No small tickets tonight" with the number of tickets checked, and
   stop.

6. For each passing ticket, record it in the ledger as `taken`. Then start one helper in that
   repository's project, in a new worktree, using the model rules for size `M`. Give it the full
   text of the [ticket brief](briefs/ticket.md), the ticket ID, its title and body, and the
   repository. Start all helpers before you wait for any.

7. Wait for every helper. When a helper fails with no usable result, record the failure and do not
   retry it in this run.

8. Post one report: a table with the ticket, the repository, the result and the helper's model. The
   result is one of: the PR link with its status; a PR preview that waits for the owner's approval;
   stopped, with the reason; or failed. Then list the tickets recorded as `too-big` this run, one
   line each with the reason.

9. For each PR preview that waits for approval, ask the owner as the `pr` skill asks, with the exact
   preview the helper returned. Publish the approved ones from the helper's worktree, as the `pr`
   skill publishes.
