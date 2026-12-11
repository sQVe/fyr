---
'fyr': minor
---

Add `fyr pr publish`, which pushes a branch, creates or updates its pull request and sets its draft
status from one previewed plan. The `pr` skill now publishes through it. With `--token`, each write
must be covered by the grant of the branch.

`fyr pr feedback publish` now hides the user part of a URL in what it prints.
