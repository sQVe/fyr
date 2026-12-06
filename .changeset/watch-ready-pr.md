---
'fyr': minor
---

`pr` watches a PR it published as ready with `fyr pr wait --until green` for up to 30 minutes. When
the PR needs action, such as a new review comment or a failed check, it runs `pr-feedback` and waits
again, for at most 2 rounds.
