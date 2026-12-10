---
'fyr': minor
---

`pr-feedback` brings a PR to ready to merge. A conflict, or a required `BEHIND`, is work on its own:
it rebases first and reports each resolved file. A check that fails the same way on the base gets a
fix PR on the base. A point from a reviewer on the PR is fixed even when no review round is left.
After a push or a rerun it waits for the checks and runs another round, for at most 3 rounds and 45
minutes.
