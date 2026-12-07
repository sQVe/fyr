---
'fyr': minor
---

Add the `nightly` skill. A scheduled run picks up to three small open ME tickets, fixes each in its
own helper and worktree, and reports the results in one thread. It keeps a ledger so it never takes
a ticket twice.
