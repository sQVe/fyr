---
'fyr': minor
---

A PR gets one full review, then at most two checks that read only the fixes. A risky change also
ends with a second full review. The count never resets, and a change with only prose that no agent
or tool reads gets no review. The growth stop and the extension to 5 rounds are gone.

`triage` fixes a low finding only together with a fix that gets a check. Otherwise it files a
follow-up ticket. It also files a ticket for each problem that was there before the change, instead
of fixing it.

`review` now runs the structure reviewer in its first round, and `pr` no longer runs `structure` on
its own. A follow-up from a record that is not clean reads the whole range on the first try.
