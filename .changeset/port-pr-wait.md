---
'fyr': patch
---

`fyr pr wait` now runs on Effect and keeps its output and exit codes. When git cannot find the
repository and prints nothing, the message now says how git exited, as in
`git could not find the repository: git exited with status 128`. When a signal ends that git call,
the message no longer starts with `git could not find the repository:`.
