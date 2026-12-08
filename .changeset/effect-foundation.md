---
'fyr': minor
---

fyr now runs on Effect 4, so a checkout needs `pnpm install` before `fyr` runs. Without its
packages, `fyr` names the missing package, says to run `pnpm install` in the checkout and exits 2.
`fyr install --check` also fails while a pinned package of the checkout is missing or has another
version. `fyr pr status` keeps its output and exit codes.
