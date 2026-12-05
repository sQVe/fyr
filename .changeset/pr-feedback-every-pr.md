---
'fyr': minor
---

`pr-feedback` handles every PR of the task, each in a checkout it owns: the named PRs, else the
thread's PRs and the current branch's stack from `fyr pr stack`. Only a named PR or the current
branch's PR publishes without a preview. The T3 rule takes the task's PRs from the thread's list,
only those of this repository.
