---
'fyr': minor
---

Add `fyr pr status [<pr>]`. It prints the ready-gate facts for the head of a pull request, and exits
0 when the pull request is ready, 1 when it is not, and 2 when it cannot read it. Without a number
it reads the open pull request of the current branch.
