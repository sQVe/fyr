---
'fyr': minor
---

`fyr pr feedback publish` now ends its output with `Result: <tag>`, which names what acts next:
`previewed`, `done`, `drift`, `refused`, `needs-approval`, `failed-call`, `unknown` or
`could-not-run`. It exits 5 when the outcome of a write is unknown, so the owner reads the pull
request. The `pr-feedback` skill acts on the tag.

When publish cannot remove its lock, it still prints each write and exits 5 when one is unknown.
