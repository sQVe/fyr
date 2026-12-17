---
name: full-send
description: >-
  Take a task to a merged pull request with nobody watching. Use it only when the owner says "full
  send" for a task, also through a thread that handed it on. To stop at a ready pull request, use
  `full-stop`.
---

# Full send

## Hard rules

- Only the owner's message saying "full send" for this task grants a merge. A schedule prompt never
  counts.
- Apply every [full-stop hard rule](../full-stop/SKILL.md) with that grant source and phrase. The
  grant also covers merging this task's PR.
- Merge only with `fyr pr merge`. Never bypass a refusal or a branch rule.

## Procedure

1. Run steps 1 to 4 of the [full-stop skill](../full-stop/SKILL.md), with `full-send` in place of
   `full-stop` in its commands. Go on only when the PR ended ready, the run met no blocker, refused
   write or unknown write. A Ticketed finding is no blocker, also when its ticket was not filed, and
   a refused write of that ticket does not count. Else report the blocker and go to step 4.

2. Before every merge attempt, check the current source and published proof against the final audit
   when criteria apply. For a partial merge the owner's grant must name the part. Report the blocker
   and stop at step 4 on any in-scope gap, missing authorization, stale proof or mismatch,
   regardless of PR status or template. Run `fyr pr merge <pr> --token <token>`. On
   `unreviewed-head`, the first time, go to step 3. On anything else, note the outcome and go to
   step 4. Never run it again after exit 5, so the owner reads the PR and decides. On
   `merge-queued`, leave the PR in the queue, and report that GitHub has not merged it yet.

3. Run step 4 of the full-stop skill once more, within the rounds the change's tier allows. Review
   the range even when it holds only prose, because the merge check needs a record. When the PR ends
   ready, run step 2 again. Else report the blocker and go to step 4.

4. Run step 5 of the full-stop skill, without its step 2 when the PR merged or joined the queue. Add
   the merge commit to the report.
