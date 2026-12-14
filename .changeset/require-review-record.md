---
'fyr': patch
---

The `pr` skill counts a review report only when its JSON record exists. Without it, `review` checks
the whole range again, even when the head has not changed.
