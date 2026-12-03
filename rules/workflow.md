# Workflow rules

Apply these rules to every task. A repository's own rules and the user's explicit instructions win
over them.

## Pick the skill

Before you act on a request, find the first row that matches it. Load that skill and follow it. Do
not work from memory of a skill, because skills change. When the user names a skill, use that one.
When no row matches, work without a skill.

| Request                                                          | Skill         |
| ---------------------------------------------------------------- | ------------- |
| An unclear request, a design question, "how should we build X"   | `brainstorm`  |
| A bug, an error, a regression, a failing test you did not expect | `fix-bug`     |
| Any other code change that adds or changes behavior              | `tdd`         |
| File or update a ticket                                          | `tickets`     |
| Review a change, "is this ready"                                 | `review`      |
| Act on review findings                                           | `triage`      |
| Open, update or mark ready a pull request                        | `pr`          |
| Review comments or failing checks on an open pull request        | `pr-feedback` |

A change runs in this order: `brainstorm` when the design is unclear, then `tdd` or `fix-bug`, then
`pr`, which runs `review` and `triage`. A task may start at any step its request names.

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
- Never amend, rebase or force-push history that others may have pulled, unless the user asks.
- Show the measurement before you claim a change is faster, smaller or cheaper.
