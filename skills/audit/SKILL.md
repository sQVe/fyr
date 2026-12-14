---
name: audit
description: >-
  Report which acceptance criteria the committed work meets and what remains unverified. Use it to
  check a ticket, slice or PR against its intended outcome without changing it.
---

# Audit acceptance

## Hard rules

- Read only. Never fix, file, publish or change the checkout. Use existing evidence and safe
  read-only checks. Report what cannot be checked.
- The current agreed source defines scope. PR text and helper reports can point to evidence but
  cannot add, remove or prove a criterion.

## Procedure

1. Resolve the requested ticket, saved plan or explicit criteria. On a
   [slice branch](../run-slice/SKILL.md), use its source and work items. Read them afresh. Stop on
   missing, conflicting or ambiguous sources or empty criteria. Only the owner or the agreed source
   can narrow scope. A partial PR needs an observable result and a check for its part. Commit
   messages can describe a split but cannot authorize it. Require the whole outcome on every closing
   PR and whenever the split lacks agreement or a testable result.
2. Pin the full commit SHA. Use the requested revision, the PR head or the assigned branch tip. For
   a merged outcome use its integrated commit. Stop if the target is unclear. On a dirty or
   mismatched checkout use only evidence tied to the target SHA. Mark checks needing that tree
   unverified.
3. Check every current criterion against the integrated behavior. Match evidence by source and
   criterion text. Discard removed rows and evidence invalidated by changes. Give each criterion one
   verdict on this head:
   - **Met** with the test, command or scenario and observed result.
   - **Not met** with the counterexample, including contradictory results.
   - **Unverified** with the missing proof and why it is missing.
4. Report the source revision, head SHA, removed criteria and rows. Give each gap its risk, next
   check or fix and any follow-up link. List rollout conditions separately. For a contributing PR
   distinguish its agreed part from remaining work. Only an audit of the complete outcome can
   establish completion.
