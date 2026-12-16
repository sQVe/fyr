---
name: slice
description: >-
  Plan ordered outcomes and ticket dependencies from an agreed design or request. Use for ticket
  planning or "Add to Linear" after a slice preview. For scoped tickets use `tickets`. To deliver a
  planned slice use `run-slice`.
---

# Slice

## Hard rules

- Choose PR boundaries during implementation and review.

## Procedure

When the owner asks to file a previewed slice plan, recover that plan, and check the agreement as
step 1 does. For a plan that quotes a request, those words are the agreement, unless a later owner
message changed them or a saved design now covers the work. When the plan names neither a digest nor
a request, the design's `sha256sum` differs from the digest, or the agreement changed, start at step
1 and ask about the new plan as if no filing was asked for. Else start at filing in step 5, or at
step 4 when the request names an issue template that the plan does not show. If the preview is
missing or ambiguous, ask which plan to use.

1. Read the saved design by path, or find its slug or topic in `fyr/designs/` under the directory
   that `git rev-parse --git-common-dir` prints. If a design the owner named is missing or several
   match, ask which file to use. A first non-blank line under the title that starts with
   `Agreed: <date>` and does not say the design was reopened, replaced or canceled shows agreement,
   as does the owner's agreement in this task to the design as it now reads.

   When no saved design covers the work, the owner's request is the agreement if it settles the
   outcomes, together with the questions the owner answered about it. Quote the request, and each
   question with its answer, in the plan. Read "the design" below as those words.

   Without agreement, or when an open decision affects the slices, settle it with `brainstorm`, then
   start again at step 1 in place of the work that `brainstorm` would start.

2. Read the parts of the repository the design touches. Find the first useful version and what each
   later slice adds. For each slice, name who benefits, what they can do, how to check the outcome,
   and when they can use it. Include any rollout condition. Account for every agreed criterion and
   keep the design's non-goals out of the plan. Give groundwork its own ticket when it needs a
   separate owner, can be completed or deferred on its own, or another ticket must wait for it. If
   no work remains, report what already covers the design and stop.

3. Use issue IDs for existing issues and stable plan references for every proposed create. Name
   direct blockers and what each provides. Use a blocker only when work depends on another issue's
   output. Put conditions that only gate rollout in **Usable when**. Put blockers first in delivery
   order and leave independent work free to run in parallel. Redraw any cycle so work can proceed.
   If that changes the design, settle the change as step 1 does.

4. Prepare the [ordered plan](templates/plan.md). If the design or owner names Linear issues or a
   project, read the relevant issues, parents, and sub-issues before proposing a layout. If the
   layout is unknown, defer grouping until the filing step settles it. Keep the existing layout when
   it is enough. Propose a parent when slices need a shared delivery plan. Propose a work sub-issue
   only if it needs its own assignment or status. When the owner names an issue template, read it as
   [tickets](../tickets/SKILL.md) step 1 does and show the fields it fills in with the plan. If the
   owner has yet to ask for filing, show the plan and ask the owner with **Add to Linear** as an
   option. When the owner asked for the work itself, each option also names the slice it starts, if
   any. Use the same plan if the owner chooses it. For unfiled delivery save the agreed plan under
   `fyr/slices/<slug>.md` in the shared Git directory. Use stable branch-safe references, report the
   path and update that same plan on agreed revisions. Never overwrite another plan.

5. For filing, follow [tickets](../tickets/SKILL.md), with these slice rules:
   - Keep a reused issue's current parent unless the owner asks to move it, and name each parent
     that differs from the plan in the report.
   - File the template fields the plan shows, and do not read the template again.
   - Carry each slice's outcome, rollout conditions and acceptance criteria into its issue body. A
     parent body states the overall outcome, the first usable slice and what later slices add.
   - Create issues in plan order, and add `blocks` relations from prerequisite to dependent.
   - Record the mapping from plan references to issue IDs in any saved plan. Use those tickets for
     filed work. Include each ticket's dependencies in the report.
