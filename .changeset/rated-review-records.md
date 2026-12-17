---
'fyr': minor
---

`fyr review record` now saves the place, rating, `write safety` tag and origin of each finding, and
refuses a finding that it calls existing in a file the range added. The findings file holds one
object per finding in place of its ID. `--previous` names the round whose findings a whole-range
round answers. `fyr pr merge` refuses a finding that is left in unless it is added, low and not
tagged `write safety`, or existing and not both high and tagged. A later round that calls a finding
resolved settles it while the head holds its fix. The new verdict `follow-up` names the ticket of a
finding. `fyr review status` says whether a head still needs a review round. fyr still reads old
records, but `fyr pr merge` refuses a chain that holds one.
