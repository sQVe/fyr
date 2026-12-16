# PR writing rules

These rules shape a PR's title and body. The `pr` skill follows them, and T3 Code's PR writer gets
them through its custom writing instructions.

## Title

Follow the repository's convention, such as `feat: ...` when its commits use Conventional Commits.
Use the imperative mood.

## Body

- Use the repository's PR template when it has one. Otherwise use the shape below.
- Describe the change being shipped, never the work that led to it. Leave out dead ends, dropped
  attempts and how the agent worked: skills run or skipped, review rounds, review findings and their
  verdicts or ratings, lists of acceptance criteria, blocker lines, model choices and word counts.
- Open with a bold lead of one or two sentences, on its own line, that a reader can stop after. Lead
  with the outcome by PR type. A feature says what the user gets. A fix gives the symptom, then the
  cause. A refactor says "no behavior change" and why. Tooling names the new developer action. Keep
  code names out of the lead. With a repository template, put the lead first in its summary section.
- Aim for 100 to 200 words, not counting artifacts.
- Verification files: when the diff touches `.github/workflows/`, `stomme.toml`, `knip.json`,
  `stryker*`, `vitest*`, `vite.config.*`, `sgconfig.yml`, `ast-grep/`, `.dependency-cruiser*`,
  `CODEOWNERS`, or `tests/laws/` at any depth (including renames and deletions), list every touched
  path under `**Verification files:**` right after the lead, also in a repository template. Leave
  the section out when untouched.
- Proof is a list of at most 4 items. Each names the command or scenario and what it showed on the
  head commit. Name that commit by its SHA. List only checks that ran on the head commit.
- "Not verified" lists at most 3 items, each with what could go wrong: a behavior of the change that
  no test covers, a repository check that failed or did not run, or a defect the PR leaves in with
  no follow-up ticket, stated as the defect a user would meet. List each defect once. When more
  remain, keep the 3 with the most risk.
- Tickets: `Fixes <id>` for the ticket the PR completes, `References <id>` for the rest, follow-ups
  included, on one line.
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

**Verification files:**

- `<only when touched: each changed CI, test, check or governance path>`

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

Fixes <ticket>. References <follow-up tickets>.

**Not verified:** <at most 3 items, each with what could go wrong.>
```
