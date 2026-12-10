---
'fyr': minor
---

`fyr pr status`, the `ready` and `blockers` of `fyr pr feedback`, and `fyr pr wait --until ready` no
longer count the merge state `BEHIND` when no rule requires an up-to-date branch. They count a
branch that GitHub cannot merge as not ready, whatever its merge state, and `fyr pr wait` prints
`Mergeable: CONFLICTING` for it when the merge state does not show the conflict. The document of
`fyr pr feedback --json` now says in `pullRequest.rebase` whether the branch must rebase, in
`pullRequest.checks` how the counted checks stand, and in `rerunnable` whether publish would rerun a
failing GitHub Actions job. The document is now version 2. `fyr pr feedback publish` refuses a
version 1 document and says to read the pull request again. It also stops with drift, before any
write, when the pull request moved to another base branch.
