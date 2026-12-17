---
'fyr': minor
---

Surface edits to CI, test, check and governance files (`.github/workflows/`, `stomme.toml`,
`knip.json`, `stryker*`, `vitest*`, `vite.config.*`, `sgconfig.yml`, `ast-grep/`,
`.dependency-cruiser*`, `CODEOWNERS`, and `tests/laws/`) in `fyr pr publish` and
`fyr pr feedback publish` previews and reports, and instruct the `pr` skill and PR writing rules to
list touched paths under `**Verification files:**` and in the final report, omitting them when
untouched.
