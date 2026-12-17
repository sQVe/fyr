---
'fyr': minor
---

A PR with an open blocker goes back to draft, also when it was ready. The agent's reply starts with
`**Blocked:**`, the wrong result and what clears it.

When every counted check was skipped or ended neutral, `fyr pr status` and `fyr pr wait` say that
none passed, and `fyr pr feedback --json` prints `checks` as `skipped`. The feedback document is now
version 3, so read the PR again before you publish from an older document.
