---
'fyr': minor
---

`fyr install` now installs into Antigravity when `~/.gemini/config` exists. It links each skill into
`~/.gemini/config/skills` and each rule into `~/.gemini/config/rules`. Each rule file starts with
`trigger: always_on` frontmatter, which Antigravity needs to load it, and the Codex and Pi rules
block leaves that frontmatter out.
