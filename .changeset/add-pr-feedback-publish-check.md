---
'fyr': minor
---

Add `fyr pr feedback publish <plan> (--dry-run | --sha256 <digest>)`. It parses a plan of writes to
a pull request and checks each target against the live pull request. `--dry-run` prints each planned
write and the digest of the plan. It exits 1 on drift, and 2 on bad input. The command sends no
write yet.
