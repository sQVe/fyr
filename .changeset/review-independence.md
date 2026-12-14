---
'fyr': minor
---

`fyr review record` now needs `--independence <kept|lost>`, and `fyr pr merge` never relies on a
review that lost its independence, also after a rebase. A record saved before this change counts as
not independent. The `full-stop` skill now also notes a PR of its branch that merged or closed.
