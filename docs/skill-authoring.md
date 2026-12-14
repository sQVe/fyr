# Skill authoring

Read this guide before you write or change a skill in `skills/`. Write every skill in the style of
the [writing rules](../rules/writing.md).

A skill costs context in every session that loads it, and every unclear line is a place where an
agent goes wrong. Keep only what changes what the agent decides or does. The full check runs
`tests/skillFiles.test.ts`, which enforces the rules a test can check.

## Shape

- Put each skill in `skills/<name>/SKILL.md`, and set `name` to the directory name.
- Write a description of at most 40 words. Say what the skill produces, then when to use it, as a
  situation. Never summarize the procedure. The agent must read the body for that.
- Quote a user phrase only when the situation would not predict it, such as "Add to Linear".
- Name another skill only when the same request could match both. Put only skill names in code spans
  in a description.
- The table in [the workflow rules](../rules/workflow.md) decides between skills. The description
  still has to route alone when the user names the skill, no row matches, or the rules are not
  loaded. Keep each description in agreement with its row.
- Start the body with one `# Title`. Follow it directly with optional `## Hard rules` and required
  `## Procedure`, in that order. Omit introductory text and all other headings.
- Keep routing in the description and workflow table. Put authorization and safety limits in hard
  rules. Put prerequisites and fallbacks there or in the first step that needs them. Check inputs
  and state early exits in the procedure.
- Keep a skill under 150 lines. A skill that needs more is doing two jobs, or it scripts mechanics
  that belong in a `fyr` command.
- Put the shape of a body the user sees, such as a PR body, in a template file next to the skill.

## Stay harness-neutral

Every harness loads the same skill text.

- Name actions, never a harness's tools. Write "read the file", not the name of a read tool.
- For a choice, ask the owner with the options and your recommendation. The reply rules decide its
  form.
- Make writes without approval, and report each one. The reply rules name the one write to ask about
  first.
- Name a check by its role in the [check rules](../rules/checks.md), never by a script name.

## One job, one model size

A harness can route a whole skill or brief to a model, but not a paragraph inside one.

- Give a skill one job that one model size can do reliably. Split a cheap mechanical job from a
  judgment-heavy one.
- When a step hands work to a helper agent, link a brief in the skill's `briefs/` folder. The skill
  check reads brief headers only there. The header names the brief's size, and a role when the role
  needs its own model, such as `size: L, role: review-finder`. Never name a model or an effort. The
  model rules in `rules/models.md` choose them, and a new role needs a row there.
- A brief for size `S` asks for a closed answer, such as `keep` or `delete` for each item.

## Keep scripts out

Shell in a skill has no tests, and each copy drifts on its own.

- A step may run one command with its arguments, such as one `gh` or `git` call.
- A step belongs in a tested `fyr` command when it writes without approval behind a condition, needs
  several commands, a condition, a loop, a retry or paging, or derives a verdict from command output
  by a fixed rule. ADR 0002, "What is code", holds the full test. Until that command exists, give
  the agent the goal and the stop conditions, not the script.
- Do not explain how a command works. Its help text and errors say that.

## State each rule once

- State a rule in the skill where it applies, and link to it from other skills.
- Never cite an ADR or a ticket. State the rule itself.
- A rule for all work, not one workflow, goes in `rules/`, not in a skill.
- Do not repeat the procedure as a checklist.

## Change a skill

Skills grow when each new feature or mistake becomes a new paragraph. Before you add text:

- Name the decision or action that changes. Find the step that already owns it, and rewrite that
  step. Add a step only when the agent makes a new decision or takes a new action.
- If the rule exists elsewhere, sharpen or move it instead of adding a copy.
- Prefer removing the wrong path. Next, prefer a `fyr` command that decides, or a check that fails
  with the fix. A command that only returns data still needs prose to read it. Keep prose for
  judgment.
- After a mistake, fix a serious first failure at once. A step that the command test in ADR 0002
  calls for gets its command at once. Otherwise let a second failure make the case.

`tests/instructionWords.json` records the words in the files Git tracks in each skill folder, briefs
and templates included, and in the Markdown files at the top of `rules/`. A tracked link counts
nothing. The full check fails until the record matches. When a count rises, tell the owner in the PR
report what you removed, or why nothing could go.

## Check a skill before you finish

- Each input the skill accepts, such as a PR number or a branch, supplies every value later steps
  use.
- Missing, ambiguous and nothing-to-do cases each end in a step: ask, stop or report.
- The report names every write others see, and a retry never sends a write twice. Check every path,
  retries included.
- Each command, flag and JSON field matches the installed CLI's `--help`.
- Each paragraph helps the agent decide or act.
