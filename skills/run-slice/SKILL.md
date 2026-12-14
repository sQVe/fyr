---
name: run-slice
description: >-
  Deliver an assigned slice or identify the next eligible one. Use it to start or resume planned
  work. For a read-only acceptance report, use `audit`.
---

# Run a slice

## Hard rules

- Selection never claims work. A branch identifies the source, never the owner.
- Use `slice/ticket/<issue-id>/<part>` for filed work or `slice/plan/<slug>/<ref>/<part>` for an
  unfiled [saved plan](../slice/SKILL.md). Use short branch-safe names and a distinct part for each
  PR. Resolve the saved plan by slug in this clone and the slice by reference. Follow a filed
  reference to its ticket. Stop if the source cannot be recovered.

## Procedure

1. Read the current tickets or agreed plan and its work items. Pin the current remote base SHA. Stop
   on conflicting scope, missing criteria or an unknown base.
2. Consider only the named slice or take the first eligible one in plan order. Skip delivered work
   and other assignments. Check each dependency's actual output. Its code must have merged and still
   be present on the base. Check non-code prerequisites by outcome. A closed PR or completed ticket
   alone proves nothing. Keep rollout conditions separate. Report the choice and blockers. Stop if
   none qualify, this is a schedule or the owner has not explicitly assigned this specific slice to
   this task.
3. Start from the pinned base or resume the assigned branch. Stop on collisions or uncertain
   ownership. Choose PR boundaries as the work becomes clear. For a partial delivery apply
   [audit](../audit/SKILL.md) step 1. Record the agreed result, check and remaining work in the
   commit message. Map each criterion to a piece and a distinguishing check. Use
   [delegate](../delegate/SKILL.md) for eligible pieces and `tdd` or `fix-bug` for the rest. Keep
   integration checks yourself. Commit each contribution.
4. [Audit](../audit/SKILL.md) the integrated result. Fix failures in this contribution once and
   audit again. Report remaining gaps and offer separate follow-ups where needed. If nothing changed
   and there is no PR, stop. Pass the source, contribution and evidence to [pr](../pr/SKILL.md), or
   return them to the calling grant for publication.
