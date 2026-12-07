---
'fyr': patch
---

End review fixing early when a follow-up round leaves only low findings. `triage` holds those fixes,
so no further round starts, and `pr` no longer suggests draft for held low findings. The preview
names each one; the PR body leaves them out. `triage` no longer fixes low existing problems in the
change and offers one ticket for them. The checker gives a reason for each low rating and judges
"added" against the merge base. The report prints the growth stop limit.
