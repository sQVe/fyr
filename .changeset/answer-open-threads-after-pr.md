---
'fyr': minor
---

When `pr` updates a PR without a watch, such as a draft or a PR the owner marked ready, it runs one
`pr-feedback` round if the PR has an unresolved thread. `triage` marks a finding that a commit on
the head already fixed as Fixed with that commit, so `pr-feedback` can reply and resolve the thread
in its publish that needs no approval.
