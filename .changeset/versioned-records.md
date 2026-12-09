---
'fyr': minor
---

The saved state of `fyr pr wait`, the document of `fyr pr feedback --json` and the plan of
`fyr pr feedback publish` now each hold `version: 1`, and fyr refuses a key that the format does not
have. fyr no longer reads these files without a version. A watcher stops on an old state file and
says to delete it and run again. Publish refuses an old document or plan and says to read the pull
request again or write the plan again. Publish also refuses a plan with a push and reruns before it
reads anything else.
