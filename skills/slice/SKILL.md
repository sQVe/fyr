---
name: slice
description:
  Turn an agreed design into ordered, PR-sized tickets with dependencies. Use it for "slice this
  design", "break this design into tickets" or "plan the PRs for this design". Use `brainstorm` to
  settle an open design and `tickets` to file or edit tickets that are already scoped.
---

# Slice

## When to use

Use this skill when the owner wants a plan for delivering an agreed
[brainstorm](../brainstorm/SKILL.md) design in one or more pull requests.

## Procedure

1. Read the saved design by path, or find its slug in `fyr/designs/` under the directory that
   `git rev-parse --git-common-dir` prints. If the design is missing or several match, ask which
   file to use. If agreement is unclear or an open decision affects the slices, ask the owner to
   settle it with `brainstorm` before you continue.

2. Read the parts of the repository the design touches. Give each slice one outcome that fits in one
   reviewable PR, with its tests and observable acceptance criteria. Account for every agreed
   criterion and keep the design's non-goals out of the plan. Include a separate prerequisite
   refactor only if it can merge on its own and unblocks later work. If no work remains, report what
   already covers the design and stop.

3. Give each slice a stable label for the preview. Name its direct prerequisites by label or by
   existing ticket ID. Explain what each prerequisite provides. Put blockers before the slices they
   block, and leave independent slices free to run in parallel. If the dependencies form a cycle,
   redraw the slices so each PR can merge in order. If that would change the design, ask the owner
   to settle the change first.

4. Prepare the [ordered plan](templates/plan.md). If the owner has yet to ask for filing, show the
   plan and end the turn with **Add to Linear** as a reply option. Use that same plan if the owner
   chooses it. For filing, follow [tickets](../tickets/SKILL.md) to settle routing and check for
   duplicates. When the owner chooses to reuse a ticket, substitute its ID in the plan and check the
   affected relations again before previewing the revised writes.

5. Show the plan with the write preview. List creates in plan order, then the `blocks` relations
   from prerequisite to dependent. Refer to a new ticket by its preview label until the create
   returns its ID. Follow `tickets` for approval, writes and recovery. Report the resulting IDs and
   URLs in plan order with their dependencies.
