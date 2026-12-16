---
'fyr': minor
---

The size of the work now picks the process. Small work starts at once, large work goes to `slice`,
and unclear work goes to `brainstorm`. Agents never ask for the size. An unattended run stops on
unclear work, and on large work unless the owner named the slice.

`brainstorm` has a short form with one or two questions and no design file. `slice` also takes an
agreed request. `pr` splits a change above 1,000 source lines before its first review when each part
passes alone. A `full-stop` or `full-send` run keeps one PR and reports its size.
