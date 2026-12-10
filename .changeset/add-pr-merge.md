---
'fyr': minor
---

Add `fyr pr merge <pr> --token <token>`. It merges a pull request only when `fyr pr status` calls
its head ready, a `full-send` grant with the token covers its branch, it is not stacked, its body
lists nothing under `**Not verified:**`, one merge method applies, and the review records cover its
head with every finding triaged and none blocked. It prints the merge commit, a refusal with its
reason, `merge-queued` or `head-changed`, and exits 5 when the outcome of the merge is unknown.
