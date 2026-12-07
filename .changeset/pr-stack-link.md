---
'fyr': minor
---

`pr` puts a new stacked PR into its GitHub native stack with `gh stack link`, in the same approved
preview. A PR is stacked when its base is the head of another open PR. The new
`fyr pr parent <base> [--head <branch>] [--sha256 <digest>] [--json]` finds the parent, prints the
exact link command and the remote to push to, and prints each reason to stop: the parent is not the
top of its stack, a PR has auto-merge on or is in a merge queue, a local branch is named only with
digits, or the branch pushes to a fork. It exits 4 when `gh-stack` is missing or older than 0.3.0,
or the repository has stacked PRs turned off. `pr` runs it before the preview, again with the
approved digest before the push and the link, which reports a changed parent, stack or remote, and
to read the stack back.
