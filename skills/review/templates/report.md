# Review report template

Leave out a section with nothing in it, except "Not read".

```markdown
# Review of <base>..<head>

Status: <complete, or incomplete with the reason>\
Branch: <the branch the range is on>\
Author: <you, or the name of whoever wrote the change>

<One sentence: what the change is for. Then each acceptance item, word for word.>

## Helpers

<The finder, the checker and any structure reviewer, as the model rules say to record helpers. Add
any lost independence, and why.>

## Findings

1. **<The defect in one sentence.>** `<file:line>`
   - Reached by: <the input, state or caller, and the wrong result>.
   - Checked: <confirmed or checker-new, the harm rating, any `write safety` tag, and the evidence>.
   - Fix: <a direction, not a patch. For someone else's change, a suggestion to the author.>

## Existing problems

<Confirmed findings the change did not add, in the same shape, numbered on from the Findings.>

## Unsure

<n>. <Candidate in one sentence> `<file:line>`: <what would settle it. For someone else's change, a
question to the author. Numbered on from the Existing problems.>

## Refuted

- <Candidate in one sentence>: <the checker's reason, with the line that shows it>.

## Triage

- <The entry's ID>: <the `triage`
  verdict, its evidence, and the commit of a fix>.

## Rounds

Round <number>: <full search, fix check <1 or 2>, or second full search>.\
Tier: <normal or risky, with the changed line or the finding that makes it risky>.\
Left: <fix checks left>, <second full search due, done or not needed>.\
Granted: <each round the owner added>.\
Reviewed: <the whole range, or the previous report's head to this head>.\
Previous: <a link to the previous report, from round 2 on>.

<ID>. <Earlier finding in one sentence> `<file:line>`, round <number>.

- Triage: <the verdict, its evidence and the fix commit, or "not triaged">.
- Now: <resolved in round <number>, or still open with the checker's reason>.

## Not read

- Finder: <the scope files and other areas it did not read, or "None">.
- Checker: <the scope files and other areas it did not read, or "None">.
- Structure: <the same for the structure reviewer, or why it did not run>.
- Failed: <each helper that failed twice, or "None">.
```
