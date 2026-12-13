---
name: slice
description: >-
  Plan delivery from an agreed design: outcomes, their order and ticket dependencies. Use it to
  break a design into tickets, and for "Add to Linear" in reply to a slice preview. For tickets that
  are already scoped, use `tickets`.
---

# Slice

## When to use

Use this skill when the owner wants a plan for delivering an agreed
[brainstorm](../brainstorm/SKILL.md) design in useful increments. Choose PR boundaries during
implementation and preparation for review.

## Procedure

When the owner asks to file a previewed slice plan, recover that plan, and check the design's
agreement as step 1 does. When the plan names no digest, or the design's `sha256sum` differs from
it, start at step 2 and ask about the new plan as if no filing was asked for. Else start at filing
in step 5, or at step 4 when the request names an issue template that the plan does not show. If the
preview is missing or ambiguous, ask which plan to use.

1. Read the saved design by path, or find its slug in `fyr/designs/` under the directory that
   `git rev-parse --git-common-dir` prints. If the design is missing or several match, ask which
   file to use. The design shows agreement when the newest status note above its first section says
   the owner agreed to the whole design, such as `Agreed: <date>`, and does not say it was reopened,
   replaced or canceled. When the notes leave the order unclear, it shows none. The owner's
   agreement in this task to the design as it now reads also counts. Without agreement, or when an
   open decision affects the slices, ask the owner to settle it with `brainstorm` before you
   continue.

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
   If that changes the design, settle the change with `brainstorm`, then start again at step 1 in
   place of the first piece of work that `brainstorm` would start.

4. Prepare the [ordered plan](templates/plan.md). If the design or owner names Linear issues or a
   project, read the relevant issues, parents, and sub-issues before proposing a layout. If the
   layout is unknown, defer grouping until the filing step settles it. Keep the existing layout when
   it is enough. Propose a parent when slices need a shared delivery plan. Propose a work sub-issue
   only if it needs its own assignment or status. When the owner names an issue template, read it as
   [tickets](../tickets/SKILL.md) step 1 does and show the fields it fills in with the plan. If the
   owner has yet to ask for filing, show the plan and ask the owner with **Add to Linear** as an
   option. Use the same plan if the owner chooses it.

5. For filing, follow [tickets](../tickets/SKILL.md), with these slice rules:
   - Keep a reused issue's current parent unless the owner asks to move it, and name each parent
     that differs from the plan in the report.
   - File the template fields the plan shows, and do not read the template again.
   - Carry each slice's outcome, rollout conditions and acceptance criteria into its issue body. A
     parent body states the overall outcome, the first usable slice and what later slices add.
   - Create issues in plan order, and add `blocks` relations from prerequisite to dependent.
   - Include each ticket's dependencies in the report.
