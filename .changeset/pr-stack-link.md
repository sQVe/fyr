---
'fyr': minor
---

`pr` puts a new stacked PR into its GitHub native stack with `gh stack link`, in the same approved
preview. A PR is stacked when its base is the head of another open PR. The preview shows the link
command and that it can change the base of any PR in the stack. `pr` stops when the parent PR is not
the top of its stack, and when `gh-stack` is missing or older than 0.3.0, or the repository has
stacked PRs turned off. After the link, `pr` reads the stack back from GitHub and compares its
number and position.
