---
'fyr': minor
---

`fyr pr merge` merges a ready PR whose body lists items under "Not verified". `triage` never fixes
an untagged low finding, calls a medium or high finding not worth changing only when a repository
rule says to keep the code, and saves a follow-up it could not file with `not filed` as its ticket.
