---
'fyr': minor
---

Add `fyr pr wait [<pr>] [--until ready|green|any-change] [--timeout <minutes>]`. It prints one line
per event on a pull request, and exits 0 when the condition holds or the pull request merged, 1 when
the pull request needs action or closed, 2 when it cannot wait, and 3 when the timeout passed first.
A move of the base branch that touches a file of the pull request is an event. It ends
`--until any-change` and never exits 1 by itself.
