---
'fyr': minor
---

Add `fyr install`. It links fyr's skills into `~/.claude/skills` and `~/.agents/skills`, links its
rules into `~/.claude/rules`, and writes the rules block into Codex's and Pi's `AGENTS.md`.
`--dry-run` prints the plan, and `--check` fails while the install is stale.
