---
name: slice
description:
  Turn an agreed design into a delivery plan with useful outcomes and dependencies. Use it for
  "slice this design", "break this design into tickets" or "what can we ship first?", and for "Add
  to Linear" in reply to a slice preview. Use `brainstorm` to settle an open design and `tickets` to
  file or edit tickets that are already scoped.
---

# Slice

## When to use

Use this skill when the owner wants a plan for delivering an agreed
[brainstorm](../brainstorm/SKILL.md) design in useful increments. Choose PR boundaries during
implementation and preparation for review.

## Procedure

When the owner asks to file a previewed slice plan, recover that plan and start at filing in step 5.
If the preview is missing or ambiguous, ask which plan to use.

1. Read the saved design by path, or find its slug in `fyr/designs/` under the directory that
   `git rev-parse --git-common-dir` prints. If the design is missing or several match, ask which
   file to use. If agreement is unclear or an open decision affects the slices, ask the owner to
   settle it with `brainstorm` before you continue.

2. Read the parts of the repository the design touches. Find the first useful version and what each
   later slice adds. For each slice, name who benefits, what they can do, how to check the outcome,
   and when they can use it. Include any rollout condition. Account for every agreed criterion and
   keep the design's non-goals out of the plan. Give groundwork its own ticket when it needs a
   separate owner, can be completed or deferred on its own, or another ticket must wait for it. If
   no work remains, report what already covers the design and stop.

3. Use issue IDs for existing issues and stable preview references for every proposed create. Name
   direct blockers and what each provides. Use a blocker only when work depends on another issue's
   output. Put conditions that only gate rollout in **Usable when**. Put blockers first in delivery
   order and leave independent work free to run in parallel. Redraw any cycle so work can proceed.
   Ask the owner first if that changes the design.

4. Prepare the [ordered plan](templates/plan.md). If the design or owner names Linear issues or a
   project, read the relevant issues, parents, and sub-issues before proposing a layout. If the
   layout is unknown, defer grouping until the filing step settles it. Keep the existing layout when
   it is enough. Propose a parent when slices need a shared delivery plan. Propose a work sub-issue
   only if it needs its own assignment or status. If the owner has yet to ask for filing, show the
   plan and end the turn with **Add to Linear** as a reply option. Use the same plan if the owner
   chooses it.

5. For filing, follow [tickets](../tickets/SKILL.md) to settle routing and check for duplicates.
   When reusing an issue, show its current parent in the plan unless the owner asks to move it.
   Preview any requested move. Carry each slice's outcome, rollout conditions, and acceptance
   criteria into its issue body. A parent body states the overall outcome, the first usable slice,
   and what later slices add. Show the plan with the exact write preview. List creates in plan
   order, with parents before children, then `blocks` relations from prerequisite to dependent.
   Follow `tickets` for approval, writes and recovery. Report the resulting IDs and URLs with their
   dependencies.
