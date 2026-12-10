---
'fyr': minor
---

`fyr pr status`, the `ready` and `blockers` of `fyr pr feedback`, and `fyr pr wait --until ready` no
longer count the merge state `BEHIND` when no rule requires an up-to-date branch.
