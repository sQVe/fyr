---
name: run-slice
description: >-
  Deliver one planned slice through a reviewed PR, or audit its acceptance criteria alone. Use it to
  start the next slice, implement a named slice, or finish a slice already in progress.
---

# Run a slice

## When to use

Start from an agreed [slice plan](../slice/SKILL.md) or its tickets. For an audit alone, identify
the slice and its branch in step 1, copy the criteria as in step 3, then run step 4 and report the
rows without fixes or publication.

## Procedure

1. Read the plan and the current slice and work tickets it names. Use the owner's selection or the
   one plan in context. Ask which to use if missing or ambiguous. Match plan references to filed
   issues and reconcile changes with the agreed design. Stop on conflicting scope or missing
   acceptance criteria.

2. Choose the first eligible slice in delivery order, or consider only the named slice. Explain the
   choice and what holds earlier slices back. When none qualifies, report the blockers and stop.
   - Judge what actually shipped from the linked PRs and the target base. Skip delivered work. A
     closed PR or a completed ticket alone proves nothing. Resolve partial merges and missing links
     against the code. Leave uncertain work blocked.
   - Check what each prerequisite must provide, including work items. Require its changes merged
     into the base and still present there. Check non-code prerequisites by their outcome. Keep
     rollout conditions separate.
   - Resume work on its existing branch only when it belongs to this task. Leave work in another
     agent's hands alone. Otherwise start on a clean task branch from the updated base. Stop on
     uncertain ownership or a mismatched checkout.

3. Copy every slice and work item criterion verbatim into the task, keyed by source and position.
   Give each a responsible piece and a test or observation that would distinguish failure. Keep
   cross-piece checks yourself. Use [delegate](../delegate/SKILL.md) for eligible pieces, passing
   the keyed criteria and tests. Build the rest with `tdd` or `fix-bug`. Keep each result with its
   criterion, including any extra acceptance items from the briefs.

4. Audit the clean, committed slice branch. Stop on the wrong branch or a dirty tree. Name the full
   head SHA and compare the rows with the original sources for omissions. Run missing checks you can
   run. Judge each criterion yourself from the integrated result. A helper's claim or a clean review
   alone proves nothing. Record one row per criterion:
   - **Met** with the test, command or scenario and the observed result that proves it.
   - **Not met** with the counterexample, including contradictory results.
   - **Unverified** with the missing evidence, reason and next check, including post-deploy checks.

   On a new head, repeat the audit. Discard evidence when what it covers changed.

5. For in-scope failures, repeat step 3 for the fixes once, then audit again. Leave work outside the
   outcome for a separate slice. Give each remaining gap its risk and next action. Reuse an existing
   follow-up or use [tickets](../tickets/SKILL.md) when separate assignment is needed. A ticket does
   not close a gap.

6. When nothing changed and there is no PR, report the audit and stop. Otherwise pass the sources,
   keyed criteria and audit to [pr](../pr/SKILL.md) for review and publication. Under a grant,
   return them to the calling skill for its publication step. Report the final rows, follow-ups and
   PR status.
