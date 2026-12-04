---
name: slice
description:
  Turn an agreed design into a delivery plan with useful outcomes and dependencies. Use it for
  "slice this design", "break this design into tickets" or "what can we ship first?". Use
  `brainstorm` to settle an open design and `tickets` to file or edit tickets that are already
  scoped.
---

# Slice

## When to use

Use this skill when the owner wants a plan for delivering an agreed
[brainstorm](../brainstorm/SKILL.md) design in useful increments. Choose PR boundaries during
implementation and preparation for review.

## Procedure

1. Read the saved design by path, or find its slug in `fyr/designs/` under the directory that
   `git rev-parse --git-common-dir` prints. If the design is missing or several match, ask which
   file to use. If agreement is unclear or an open decision affects the slices, ask the owner to
   settle it with `brainstorm` before you continue.

2. Read the parts of the repository the design touches. Find the first useful version and what each
   later slice adds. For each slice, name who benefits, what they can do, how to check the outcome,
   and when they can use it. Include any rollout condition. Account for every agreed criterion and
   keep the design's non-goals out of the plan. Give groundwork its own ticket only when it needs
   separate ownership or another ticket must wait for it. If no work remains, report what already
   covers the design and stop.

3. Give each slice a stable label for the preview. Name its direct prerequisites by label or by
   existing ticket ID. Explain what each prerequisite provides. Put blockers before the slices they
   block, and leave independent slices free to run in parallel. If the dependencies form a cycle,
   redraw the slices so the work can proceed. If that would change the design, ask the owner to
   settle the change first.

4. Prepare the [ordered plan](templates/plan.md). Keep the existing issue layout when it is enough
   to track delivery. Propose a parent issue when several slices need a shared delivery plan. Keep
   existing sub-issues with their slice and propose a new work sub-issue only if it needs its own
   assignment or status. If the owner has yet to ask for filing, show the plan and end the turn with
   **Add to Linear** as a reply option. Use that same plan if the owner chooses it.

5. For filing, follow [tickets](../tickets/SKILL.md) to settle routing and check for duplicates.
   When the owner chooses to reuse an issue, substitute its ID and check the affected relations
   again. Show the plan with the exact write preview. List creates in plan order, with parents
   before their children, then `blocks` relations from prerequisite to dependent. Follow `tickets`
   for approval, writes and recovery. Report the resulting IDs and URLs with their dependencies.
