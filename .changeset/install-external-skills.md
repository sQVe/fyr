---
'fyr': minor
---

`fyr install` now links the `open-code-review-delegate` skill from the new `external-skills/` folder
into every harness. It also links each rule into T3 Code's private Antigravity profiles, which T3
gives the skills but not the rules. If the skill is already installed as a folder or another link,
remove it first, because `fyr install` reports it as a conflict and writes nothing.
