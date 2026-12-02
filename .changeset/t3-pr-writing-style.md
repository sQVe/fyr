---
'fyr': minor
---

Move the `pr` skill's title and body rules into `skills/pr/templates/writing.md`, and add
`pnpm run t3:sync-writing-style`, which copies those rules into T3 Code's custom writing
instructions so PRs from T3's create PR UI follow them too.
