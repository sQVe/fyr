---
'fyr': patch
---

In T3 Code, a skill's background `fyr pr wait` is followed right away by `t3_background_wait`, so
the thread shows it is still waiting instead of looking done.
