---
'fyr': minor
---

Add `fyr pr restack <pr> [--until <layer>] [--continue]`. It rebases each open layer above a pull
request onto the local head of the layer below it, each in its own worktree, and prints one line per
layer. It stops at a layer it must not rebase and at a conflict, and `--continue` goes on after the
conflict is resolved. `--until` ends the restack at one layer. It never pushes or fetches.

`pr-feedback` now restacks the layers above a changed pull request with `fyr pr restack`, and adds a
worktree on the branch of a layer, so that the command can rebase it.
