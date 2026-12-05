---
'fyr': minor
---

Add `fyr pr wait [<pr>] [--until ready|green|any-change]`. It prints one line per event on a pull
request, and exits 0 when the condition holds or the pull request merged, 1 when an event needs
action or the pull request closed, and 2 when it cannot wait.
