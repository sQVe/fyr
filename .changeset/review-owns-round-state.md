---
'fyr': patch
---

`review` now owns the round state. Its report says which fixes a next round would review, and
`triage` holds the rest. `review` also says when an earlier report already covers the head, so `pr`
no longer repeats the report-name and coverage rules. A "nit", a finding rated low with no
`write safety` tag, is defined once and used by `triage`, `pr` and ADR 0009.
