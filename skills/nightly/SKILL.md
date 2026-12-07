---
name: nightly
description: >-
  Fixes up to three small backlog tickets overnight and reports the results in one thread. Use it
  when a scheduled run or the owner starts the nightly ticket run.
---

# Nightly

## When to use

Use this skill when a scheduled task or the owner starts the nightly run. The run takes small
tickets the owner filed for later, so filing a ticket is enough to get it fixed.

## Hard rules

- Take at most 3 tickets per run, and at most 1 per repository.
- Take tickets only from the Linear team `ME`.
- Make no Linear write. The PR names the ticket ID, and Linear links it from there.
- When a ticket is unclear or needs a design choice, skip it. Never guess the owner's intent.

## Procedure

1. Read the ledger at `~/.local/state/fyr/nightly.json`. It lists each ticket an earlier run took or
   judged too big, with the date and the reason. Treat a missing file as an empty ledger. When the
   file cannot be read as that list, stop and report it.

2. List the candidates with
   `linear issue query --team ME --state backlog --state unstarted --limit all --json`. Drop each
   ticket that:
   - is in the ledger;
   - has the label `human`, `hitl` or `agent-ticket`;
   - is assigned to someone other than the owner;
   - is blocked by an open ticket, as its inverse relations show. Do not add it to the ledger, so a
     later run takes it once the blocker closes;
   - has no Linear project, or a project whose name matches no GitHub repository, or more than one,
     among the checkouts under `~/code`, ignoring case. Count repositories, not checkouts: the
     worktrees of one repository are one match. The match is the ticket's repository.

3. In each repository left, list its open PRs with
   `gh pr list --state open --search "<id> in:title,body"`, and drop each ticket that an open PR
   names.

4. Read each remaining ticket with `linear issue view <id> --json`, until 3 tickets pass. A ticket
   passes when it has no children, it asks for one clear fix or chore, the change likely stays in
   one area of the code, and it leaves no design question open. Add each failed ticket to the ledger
   as too big, with the reason. Keep at most 1 passing ticket per repository.

5. When no ticket passes, post "No small tickets tonight" with the number of tickets checked and the
   tickets judged too big, listed as step 8 lists them, and stop.

6. For each passing ticket, fetch its repository and add a detached worktree at the tip of its
   default branch with `git worktree add --detach <path> origin/<default branch>`. Start one helper,
   using the model rules for size `M`. Give it the full text of the
   [ticket brief](briefs/ticket.md), the ticket ID, its title and body, the repository and the
   worktree path. Add the ticket to the ledger as taken once its helper starts. Start all helpers
   before you wait for any.

7. Wait for every helper. When a helper fails with no usable result, record the failure and do not
   retry it in this run.

8. Post one report: a table with the ticket, the repository, the result, and the helper's model,
   place, effort and any fallback as the model rules record them. The result is one of: a PR preview
   that waits for the owner; stopped, with the reason; or failed. Then list the tickets judged too
   big this run, one line each with the reason. A ticket stays in the ledger until the owner removes
   it.

9. For each PR preview, continue the `pr` skill as the agent that started a delegate, in that
   helper's worktree. Its focused checks run before you ask the owner.
