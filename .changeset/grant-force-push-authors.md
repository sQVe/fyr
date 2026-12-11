---
'fyr': patch
---

Under a grant, `fyr pr publish` now asks before a force push from a shallow clone or with an empty
`user.email`, because either can drop another author's commit unseen.
