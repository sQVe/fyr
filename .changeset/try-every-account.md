---
'fyr': patch
---

Treat each place that runs a model as a separate account with its own usage. After a usage failure,
including one partway through a run, a helper starts again on another account before the model
counts as unavailable.
