---
'fyr': minor
---

`fyr pr feedback --json` now prints `pullRequest.mergeState`, and the verdict of `fyr pr status` as
`ready` and `blockers`. `blockers` lists each reason that `fyr pr status` gives after
`Ready: not ready:`, such as `merge state is DIRTY`, and `ready` is true when none is left. When the
verdict cannot be read, such as past 100 review threads, or the head moves during the read, `ready`
is false and `blockers` says why. The rest of the document is still printed.
