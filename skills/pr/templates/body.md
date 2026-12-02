# PR body template

Use this shape when the repository has no PR template. Leave out a section with nothing to say,
except "Not verified" when something is.

```markdown
<What changes, for whom, and why this is the fix. One short paragraph, no history.>

<Where to start reading, when the diff is large.>

**Proof** on `<head commit>`:

- <A command, test or scenario, and what it showed.>

**Artifacts:**

![<What the screenshot shows>](<local path to the image>)

<details>
<summary><The command whose output this is></summary>

<The output, trimmed to the part that shows the change.>

</details>

Fixes <ticket>

**Not verified:** <anything that failed, was skipped, or was never tested.>
```
