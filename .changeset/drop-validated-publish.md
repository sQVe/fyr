---
'fyr': minor
---

Drop the `validated` mode of `fyr pr feedback publish`. A plan now holds version 2 and no `mode`,
and publish refuses a plan of version 1. The `pr-feedback` skill writes version 2.
