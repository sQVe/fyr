# Review report template

Leave out a section with nothing in it, except "Not read".

```markdown
# Review of <base>..<head>

Status: <complete, or incomplete with the reason>\
Author: <you, or the name of whoever wrote the change>

<One sentence: what the change is for.>

## Helpers

- Finder: <the model that ran>, on <the requested place>, <the requested effort>. <Any fallback,
  switch or lost independence, and why.>
- Checker: <the model that ran>, on <the requested place>, <the requested effort>. <Any fallback,
  switch or lost independence, and why.>

## Findings

1. **<The defect in one sentence.>** `<file:line>`
   - Reached by: <the input, state or caller, and the wrong result>.
   - Checked: <confirmed or checker-new, the harm rating, and the evidence>.
   - Fix: <a direction, not a patch. For someone else's change, a suggestion to the author.>

## Existing problems

<Confirmed findings the change did not add, in the same shape.>

## Unsure

- <Candidate in one sentence> `<file:line>`: <what would settle it. For someone else's change, a
  question to the author.>

## Refuted

- <Candidate in one sentence>: <the checker's reason, with the line that shows it>.

## Not read

- Finder: <the scope files and other areas it did not read, or "None">.
- Checker: <the scope files and other areas it did not read, or "None">.
- Failed: <each helper that failed twice, or "None">.
```
