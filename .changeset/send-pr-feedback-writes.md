---
'fyr': minor
---

`fyr pr feedback publish` sends the push, body, reruns, replies, summary comment and resolutions in
that order. Use `--sha256` for plans without drafts and `--approved-sha256` for accepted drafts. It
rereads each target before its write, skips a write that is in place already, and waits one second
between writes. It prints each write as `landed`, `already`, `not sent` or `unknown`. It exits 0
when every write is in place, and 1 when it stops on drift or a failed call, with the writes that
landed.
