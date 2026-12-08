---
'fyr': patch
---

`fyr pr feedback <pr> --json` now runs on Effect. It keeps its document, its output and its exit
codes. When it cannot make the folder for the failed logs, the message names the folder with the
random end of its name, such as `fyr-pr-feedback-b0zkzr`, in place of `fyr-pr-feedback-XXXXXX`.
