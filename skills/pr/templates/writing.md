# PR writing rules

These rules shape a PR's title and body. The `pr` skill follows them, and T3 Code's PR writer gets
them through its custom writing instructions.

## Title

Follow the repository's convention, such as `feat: ...` when its commits use Conventional Commits.
Use the imperative mood.

## Body

- Use the repository's PR template when it has one. Otherwise use the shape below.
- Describe the change as it stands, never the work that led to it. Leave out dead ends, dropped
  attempts and how the agent worked: skills run or skipped, review rounds, finding verdicts, model
  choices and word counts.
- While an open item blocks the merge, put `**Blocked:** <wrong result>. <what clears it>.` on its
  own line above everything else, also in a repository template. Take the most harmful item and say
  what goes wrong for a user. List every open item, this one too, under "Not verified".
- Open with a bold lead of one or two sentences, on its own line, that a reader can stop after. Lead
  with the outcome by PR type. A feature says what the user gets. A fix gives the symptom, then the
  cause. A refactor says "no behavior change" and why. Tooling names the new developer action. Keep
  code names out of the lead. With a repository template, put the lead first in its summary section.
- Aim for 100 to 200 words, not counting artifacts.
- Proof is a list. Each item names the command or scenario and what was observed on the head commit.
  Name that commit by its SHA. List only checks that ran on the head commit.
- "Not verified" lists what the proof does not cover, each with what could go wrong: a behavior or
  case of the change with no test, a repository check that failed or did not run, and a defect the
  PR leaves in, stated as the defect.
- When given an audit, show each criterion in this PR's scope with its source. Put evidence under
  Proof and gaps under "Not verified" with risk, next action and any follow-up link. Separate
  remaining contributions and rollout conditions. Reference incomplete tickets.
- Tickets: `Fixes <id>` for the ticket the PR completes, `References <id>` for the rest.
- Write commit SHAs bare, never in a code span, so GitHub links them. Cite code with a bare
  `https://github.com/<owner>/<repo>/blob/<full SHA>/<path>#L<start>-L<end>` URL, never link text,
  so GitHub shows the lines.
- Artifacts: when a reviewer can see the change, show it, captured from the head commit.
  - A screen change: before and after screenshots.
  - An interaction: one short, silent recording of a scripted run that checks each step.
  - A command, report or generated file: its output, trimmed to what shows the change, in a
    collapsed `<details>` block. Link a long log from the CI run instead.

## Shape

Leave out a section with nothing to say, except "Not verified" when something is.

```markdown
**Blocked:** <only while something blocks the merge: wrong result. What clears it.>

**<The lead: what changes and for whom, in one or two sentences.>**

<Why this is the fix, and the cause or constraint the diff cannot show. One short paragraph, no
history.>

**Proof** on <head commit SHA>:

- <A command, test or scenario, and what it showed.>

**Artifacts:**

![<What the screenshot shows>](<local path to the image>)

<details>
<summary><The command whose output this is></summary>

<The output, trimmed to the part that shows the change.>

</details>

Fixes <ticket>

**Not verified:** <each item, and what could go wrong.>
```
