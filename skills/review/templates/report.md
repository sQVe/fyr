# Review report template

Leave out a section with nothing in it, except "Not read".

```markdown
# Review of <base>..<head>

<One sentence: what the change is for.>

## Findings

1. **<The defect in one sentence.>** `<file:line>`
   - Reached by: <the input, state or caller, and the wrong result>.
   - Checked: <confirmed or checker-new, and the evidence>.
   - Fix: <a direction, not a patch>.

## Existing problems

<Findings in code the change did not touch, in the same shape.>

## Refuted

- <Candidate in one sentence>: <the checker's reason, with the line that shows it>.

## Not read

<Files or areas no helper read, and any helper that failed. "None" when everything was read.>
```
