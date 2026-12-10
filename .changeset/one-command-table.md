---
'fyr': patch
---

Parse every `fyr` command from one command table, which also builds the usage text. A command line
with several argument errors can now report a different one first, still with exit 2.
