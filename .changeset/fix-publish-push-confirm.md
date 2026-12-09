---
'fyr': patch
---

`fyr pr feedback publish` now waits up to 15 seconds for the pull request to show a push before it
reports the push as `unknown`, so a push that GitHub shows late no longer stops the replies and
resolves of the same plan.
