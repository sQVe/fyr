---
name: run-slice
description: >-
  Deliver one planned slice through a reviewed PR, or audit its acceptance criteria alone. Use it to
  start the next slice, implement a named slice, or finish a slice already in progress.
---

# Run a slice

## When to use

Start from an agreed [slice plan](../slice/SKILL.md) or its tickets. For an audit alone, use step 1
and copy the criteria from step 3. Pin the task branch from the assignment or linked PR, or the
merge commit for a merged slice. Stop if missing or ambiguous. Run step 4 on that checkout and
report the rows without fixes or publication.

## Procedure

1. Read the plan and the current slice and work tickets it names. Use the owner's selection or the
   one plan in context. Ask which to use if missing or ambiguous. Match plan references to filed
   issues and reconcile changes with the agreed design. Stop on conflicting scope or missing
   acceptance criteria.

2. Pin the current remote base SHA before selection. Stop if unavailable. Choose the first eligible
   slice in delivery order, or consider only the named slice. Explain the choice and what holds
   earlier slices back. When none qualifies, report the blockers and stop.
   - Judge what actually shipped from the linked PRs and the target base. Skip delivered work. A
     closed PR or a completed ticket alone proves nothing. Resolve partial merges and missing links
     against the code. Leave uncertain work blocked.
   - Check what each prerequisite must provide, including work items. Require its changes merged
     into the base and still present there. Check non-code prerequisites by their outcome. Keep
     rollout conditions separate.
   - Exclude slices owned by others or with unclear ownership. Require an owner or tracker
     assignment of the slice to this task alone, even when other clones are unknown. An exclusive
     request to deliver the next slice of this plan counts. With no assignment, report the candidate
     and stop. For new work choose a branch unique to this task. Never infer ownership from a name
     or author. Stop if a new branch already exists locally or remotely. Resume only from a matching
     assignment in the task history, tracker or owner handover naming the slice and branch.

3. Record the slice, branch and base in the task for resumption. Use the pinned branch. On first
   start without a grant, create a new branch only for new work from the pinned base SHA. Stop on a
   creation collision, competing checkout or uncertain assignment. Copy every slice and work item
   criterion verbatim into the task, keyed by source and position. Give each a responsible piece and
   a test or observation that would distinguish failure. Keep cross-piece checks yourself. Use
   [delegate](../delegate/SKILL.md) for eligible pieces, passing the keyed criteria and tests. Build
   the rest with `tdd` or `fix-bug`. Keep each result with its criterion, including any extra
   acceptance items from the briefs. Commit the task changes before auditing.

4. Audit the pinned revision. Stop on a mismatched checkout or dirty tree. Name the full head SHA
   and compare the rows with the original sources for omissions. Run missing checks you can run.
   Judge each criterion yourself from the integrated result. A helper's claim or a clean review
   alone proves nothing. Record one row per criterion:
   - **Met** with the test, command or scenario and the observed result that proves it.
   - **Not met** with the counterexample, including contradictory results.
   - **Unverified** with the missing evidence, reason and next check, including post-deploy checks.

   Keep "Usable when" conditions separate from criterion verdicts. On a new head, repeat the audit.
   Discard evidence when what it covers changed.

5. For in-scope failures, assign and commit the fixes once as in step 3, then audit again. Leave
   work outside the outcome for a separate slice. Give each remaining gap its risk and next action.
   Reuse an existing follow-up or use [tickets](../tickets/SKILL.md) when separate assignment is
   needed. A ticket does not close a gap.

6. When nothing changed and there is no PR, report the audit and stop. Otherwise pass the sources,
   keyed criteria, rollout conditions and audit to [pr](../pr/SKILL.md) for review and publication.
   Under a grant, return them to the calling skill for its publication step. Report the final rows,
   follow-ups and PR status.
