---
'fyr': minor
---

`fyr pr feedback --json` now prints `pullRequest.mergeState`, and the verdict of `fyr pr status` as
`ready` and `blockers`. `blockers` lists each reason that `fyr pr status` gives after
`Ready: not ready:`, such as `merge state is DIRTY`, and `ready` is true when none is left. The read
now also fails when a pull request has more than 100 review threads, reviews or review requests, as
`fyr pr status` does.
