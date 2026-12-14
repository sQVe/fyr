---
'fyr': patch
---

`fyr review record` now refuses a round when the checkout is not `--head` with no change, unless the
report is `-dirty`, so a round is recorded before any fix. It also refuses an incremental round
whose `--from` record is not clean.
