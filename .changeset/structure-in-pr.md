---
'fyr': minor
---

`pr` runs `structure` once before the first review round when the change has 100 or more changed
lines outside tests, lockfiles and generated files and is not mechanical, such as a rename.
`structure` saves its report in `fyr/reviews/`, and `triage` acts on it.
