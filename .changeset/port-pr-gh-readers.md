---
'fyr': minor
---

fyr's GitHub reads now run on Effect. When gh returns an unexpected response, the message names the
field, such as
`gh returned an unexpected response at data.repository.pullRequest.headRefOid: Expected string`. A
completed check run without a conclusion now says
`gh returned a completed check run without a conclusion`. A ruleset rule that requires an up-to-date
branch but lists no checks no longer stops `fyr pr status` and `fyr pr wait`. It counts as not
requiring an up-to-date branch.

`fyr pr wait` now stops on a bug while it listens for events, instead of falling back to polling.
When gh returns a page cursor it returned before, fyr stops with an error instead of asking for the
same page forever.
