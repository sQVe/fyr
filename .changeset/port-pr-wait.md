---
'fyr': patch
---

`fyr pr wait` now runs on Effect and keeps its output and exit codes. When git cannot find the
repository and prints nothing, the message now says how git exited, as in
`git could not find the repository: git exited with status 128`. When a signal ends that git call,
the message no longer starts with `git could not find the repository:`.

When a signal ends git and git prints nothing, fyr now names the signal, as in
`git was ended by signal SIGTERM`, in place of `git exited with status null`. This holds for
`fyr pr stack`, `fyr pr parent`, `fyr pr rebased`, `fyr pr feedback publish` and `fyr pr wait`.
