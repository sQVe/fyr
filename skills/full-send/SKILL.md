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
   `full-stop` in its commands. Go on only when the PR ended ready, the run met no blocker, refused
   write or unknown write, and no review report of the branch's commits lost its independence. Else
   report the blocker and go to step 4.

2. Run `fyr pr merge <pr> --token <token>`. On `unreviewed-head`, the first time, go to step 3. On
   anything else, note the outcome and go to step 4. Never run it again after exit 5, so the owner
   reads the PR and decides. On `merge-queued`, leave the PR in the queue, and report that GitHub
   has not merged it yet.

3. Run the `review` skill once on the final head. The owner's words add this one round to its
   budget, so save it as that skill says. They do not lift the growth stop. When the round gives a
   complete, independent report with no confirmed finding, run step 2 again. Else report the blocker
   and go to step 4.

4. Run step 5 of the full-stop skill, without its step 2 when the PR merged or joined the queue. Add
   the merge commit to the report.
