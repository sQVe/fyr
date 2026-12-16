---
'fyr': patch
---

`pr-feedback` shows exact GitHub comment drafts, destinations and paired thread resolutions before
asking the owner to accept them. `fyr pr feedback publish --sha256` stops with `needs-approval` when
a plan contains drafts. Use `--approved-sha256` with the accepted plan's digest.
