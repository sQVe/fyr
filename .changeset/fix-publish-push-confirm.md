---
'fyr': patch
---

`fyr pr feedback publish` now reads the pull request up to four times after a push, with pauses that
add up to 15 seconds, before it reports the push as `unknown`. A push that GitHub shows late, or a
read that fails once, no longer stops the replies and resolves of the same plan.
