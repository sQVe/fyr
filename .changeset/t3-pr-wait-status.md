---
'fyr': patch
---

In T3 Code, when T3 lists `t3_background_wait`, a skill's background `fyr pr wait` is followed right
away by that call, so the thread shows it is still waiting instead of looking done.
