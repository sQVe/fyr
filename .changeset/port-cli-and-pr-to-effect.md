---
'fyr': patch
---

Port `fyr install`, `fyr pr stack`, `fyr pr parent`, `fyr pr rebased`, the root CLI and feedback
document and plan decoding to Effect services, Effect Schema and Effect `Console`, and simplify
shared CLI option parsing, state-file writes and `git`/`gh` helpers.

Malformed `gh` responses in `pr stack` and `pr parent` now report Schema paths, and an invalid
repository URL reports a `GhResponseError` instead of a `TypeError`.
