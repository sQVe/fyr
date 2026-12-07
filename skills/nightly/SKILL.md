---
name: nightly
description: >-
  Fixes one small backlog ticket for the current repository and reports the result. Use it when a
  scheduled run or the owner starts the nightly ticket run.
---

# Nightly

## When to use

Use this skill when a scheduled task or the owner starts the nightly run in a repository. Each
repository has its own scheduled run, so filing a ticket is enough to get it fixed.

## Hard rules

- Take at most 1 ticket per run, and stop once the ledger shows 3 tickets taken today across all
  repositories.
- Take tickets only from the Linear team `ME`, and only for the current repository.
- Make no Linear write. The PR names the ticket ID, and Linear links it from there.
- When a ticket is unclear or needs a design choice, skip it. Never guess the owner's intent.

## Procedure

1. Read the ledger at `~/.local/state/fyr/nightly.json`. It lists each ticket an earlier run took or
   judged too big, with the date and the reason. Treat a missing file as an empty ledger. When the
   file cannot be read as that list, stop and report it. When it shows 3 tickets taken today, post
   "Daily goal reached" and stop.

2. List the candidates with
   `linear issue query --team ME --state backlog --state unstarted --limit all --json`. Keep only
   tickets whose Linear project name matches the name that `gh repo view --json name` prints,
   ignoring case. Drop each ticket that:
   - is in the ledger;
   - has the label `human`, `hitl` or `agent-ticket`;
   - is assigned to someone other than the owner;
   - is blocked by an open ticket, as its inverse relations show. Do not add it to the ledger, so a
     later run takes it once the blocker closes.

3. List the open PRs with `gh pr list --state open --search "<id> in:title,body"`, and drop each
   ticket that an open PR names.

4. Read each remaining ticket with `linear issue view <id> --json`, until one passes. A ticket
   passes when it has no children, it asks for one clear fix or chore, the change likely stays in
   one area of the code, and it leaves no design question open. Add each failed ticket to the ledger
   as too big, with the reason.

5. When no ticket passes, post "No small tickets tonight" with the number of tickets checked and the
   tickets judged too big, listed as step 7 lists them, and stop.

6. Add the passing ticket to the ledger as taken. Then start one helper in a new worktree of this
   repository, using the model rules for size `M`. Give it the full text of the
   [ticket brief](briefs/ticket.md), the ticket ID, its title and body. Wait for it. When it fails
   with no usable result, do not retry it in this run.

7. Post the report: the ticket, the result, and the helper's model, place, effort and any fallback
   as the model rules record them. The result is one of: a PR preview that waits for the owner;
   stopped, with the reason; or failed. Then list the tickets judged too big this run, one line each
   with the reason. A ticket stays in the ledger until the owner removes it.

8. For a PR preview, continue the `pr` skill as the agent that started a delegate, in the helper's
   worktree. Its focused checks run before you ask the owner.
