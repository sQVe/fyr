---
'fyr': minor
---

Add `fyr grant start`, `fyr grant show` and `fyr grant end`. `start` records the owner's grant for
one task on one branch: `--dry-run` prints the record and its digest, and `--sha256 <digest>` writes
it and prints a token. It refuses the default branch, a repository with no default branch, a branch
with an active grant, full-send from a schedule, and a kind above `git config fyr.grant.max`, which
allows no grant while it is unset. A grant expires 90 minutes after its start, and `end` removes it
only with its token.
