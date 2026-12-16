---
'fyr': minor
---

`fyr review record` now saves the place, rating, `write safety` tag and origin of each finding, and
refuses a finding that it calls existing in a file the range added. The findings file holds one
object per finding in place of its ID. `fyr pr merge` refuses a finding that is left in unless it is
added and low, or existing and not a high `write safety` one. A later round that calls a finding
resolved settles it. The new verdict `follow-up` names the ticket of a finding. `fyr review status`
says whether a head still needs a review round. fyr still reads old records, but `fyr pr merge`
refuses a chain that holds one.
