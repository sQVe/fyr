---
'fyr': minor
---

Add `fyr review record` and `fyr review verdicts`. `record` saves a JSON record of one review round
beside its report in `fyr/reviews/`, with the full commit IDs of its range, the round it follows,
and its finding IDs. It refuses a report outside `fyr/reviews/`, a report that has a record, a
`--from` that is not `--base` and no record's head, and a base or from that is no ancestor of the
head. `verdicts` adds triage verdicts to a record, and refuses a finding that no record of its chain
lists and a fixed commit outside the range from the base to the checkout.
