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
- For a slice, include every criterion with its source and position, even beyond the word target.
  Put met items with their evidence under Proof and gaps under "Not verified". Include each gap's
  risk, next action and follow-up link when available, even for accepted gaps. State rollout
  conditions separately. Reference incomplete tickets without closing them.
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
