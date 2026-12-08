---
'fyr': minor
---

`fyr pr feedback publish <plan> --sha256 <digest>` now sends the writes of the plan: the push, the
body, the reruns, the replies, the summary comment and the resolves, in that order. It rereads each
target before its write, skips a write that is in place already, and waits one second between
writes. It prints each write as `landed`, `already`, `not sent` or `unknown`. It exits 0 when every
write is in place, and 1 when it stops on drift or a failed call, with the writes that landed.
