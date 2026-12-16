---
trigger: always_on
---

# Workflow rules

Apply these rules to every task. A repository's own rules and the user's explicit instructions win
over them.

## Pick the skill

Before you act on a request, find the first row that matches it. Load that skill and follow it. Do
not work from memory of a skill, because skills change. When the user names a skill, use that one.
When no row matches, work without a skill.

| Request                                                                                                     | Skill            |
| ----------------------------------------------------------------------------------------------------------- | ---------------- |
| "Full send" for a task: take it to a merged pull request                                                    | `full-send`      |
| "Full stop" for a task: take it to a ready pull request                                                     | `full-stop`      |
| Review how a task went or compare saved task logs for workflow mistakes (exclude code review)               | `retrospective`  |
| "Huddle", "discuss this with Fable & Astra", or a second opinion on a design, plan or question, not on code | `huddle`         |
| Remove redundant code comments from named files or a diff                                                   | `prune-comments` |
| Review comments, failing checks, a merge conflict or an out-of-date branch on an open pull request          | `pr-feedback`    |
| Plan delivery outcomes and ticket dependencies from an agreed design                                        | `slice`          |
| Resume a previewed slice plan, including "Add to Linear"                                                    | `slice`          |
| Start or resume a planned slice, or select the next one                                                     | `run-slice`      |
| Audit acceptance criteria for a ticket, slice or PR without edits                                           | `audit`          |
| File or update a ticket, including "file a bug", or write a Linear comment, relation or status              | `tickets`        |
| Act on review findings about your own change                                                                | `triage`         |
| Test a user journey in the running product                                                                  | `qa`             |
| An unclear request, a design question, "how should we build X"                                              | `brainstorm`     |
| Hand a piece of agreed work to a helper agent, "delegate this"                                              | `delegate`       |
| Fix a defect: broken behavior, a regression, a test that fails unexpectedly                                 | `fix-bug`        |
| Any other code change that adds or changes behavior                                                         | `tdd`            |
| Review a change or a teammate's pull request, "is this ready"                                               | `review`         |
| Open, update or mark ready a pull request                                                                   | `pr`             |

A change starts with `brainstorm`, with optional `huddle`, when the design is unclear. Then run
`tdd` or `fix-bug`, or `delegate` for a piece a helper can build, then `pr`, which runs `structure`
once, then `review` and `triage`, when no review covers the branch. A task may start at any step its
request names. When the owner asks for a ticket plan, use `slice` after design agreement.

Move to the next step without asking. After design agreement, start the first piece of work. Commit
and rebase local branches, run local checks and the review rounds the budget allows, and start `pr`
when the work is done. Stop only for a choice the reply rules say to ask, or a stop a skill names.

## Hand over to another thread

When passing unfinished work to another thread, include the goal, agreed decisions, completed work,
remaining work, relevant evidence and any blockers. Identify the branch and commit when applicable.

## Hand over to a helper agent

A helper agent gets only its prompt. Write the prompt so it can work without your context:

- the goal, and what is already done or ruled out;
- the pinned scope: files, commits, or the branch and its base;
- what the helper may change, and that it must never push, publish or write to a tracker;
- the evidence to return, and when to stop and report instead of guessing.

When a skill has a brief for the helper, put the brief's full text in the prompt, never a path or a
summary. Check what a helper reports before you repeat it as a fact.

## Habits

- Group commits by logical change.
- Force-push only the task's own branch, with `--force-with-lease`. Ask before a force-push that
  drops a commit someone else wrote.
- Show the measurement before you claim a change is faster, smaller or cheaper.
