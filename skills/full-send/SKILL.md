---
name: full-send
description: >-
  Take a task to a merged pull request with nobody watching. Use it only when the owner says "full
  send" for a task. To stop at a ready pull request, use `full-stop`.
---

# Full send

## When to use

Use this skill when the owner's message says "full send" for a task. A schedule prompt never counts.

## Hard rules

- Follow every hard rule of the [full-stop skill](../full-stop/SKILL.md), except that the grant
  covers the merge of this task's PR.
- Merge only with `fyr pr merge`. Never bypass a refusal or a branch rule.

## Procedure

1. Run steps 1 to 4 of the [full-stop skill](../full-stop/SKILL.md), with `full-send` in place of
   `full-stop` in its commands. When the PR did not end ready, or the latest review report of the
   branch says the review lost its independence, go to step 4.

2. Run `fyr pr merge <pr> --token <token>`, and act on what it prints.
   - On `unreviewed-head`, the first time, go to step 3.
   - On exit 5, never run it again. The owner reads the PR and decides.
   - On `merge-queued`, leave the PR in the queue, and report that GitHub has not merged it yet.
   - On any other refusal or failure, report it as the blocker.

3. Run the `review` skill once on the final head. The owner's words add this one round to its
   budget, but they do not lift the growth stop. When the report is incomplete, lost its
   independence, or confirms any finding, report that as the blocker. Else run step 2 again.

4. Run step 5 of the full-stop skill, without its step 2 when the PR merged or joined the queue. Add
   the merge commit to the report.
