---
name: structure
description: >-
  Run one reviewer to find removable complexity, scattered special cases, oversized files and logic
  in the wrong layer. Reports findings without edits. Run only when the owner asks for this skill,
  such as "$structure" or "run structure on this branch". Use `review` to find defects in a change.
---

# Structure

## Hard rules

- Start only at the owner's explicit request for a structure review.
- Keep the review read-only and report findings in the reply.

## Procedure

1. Pin the scope. Use the files, directory or commit range the owner names. For a named branch,
   review its changes from the merge base with its base branch to its tip. With no scope named,
   review from the current branch's merge base through the working tree, including untracked files.
   The base branch is the parent branch for a stacked branch and the default branch otherwise.
   Record full commit IDs for ranges and whether the scope includes working tree changes. Ask when a
   scope or base cannot be resolved. If the scope is empty, say so and stop.

2. Start one fresh reviewer using the model rules for size `L`. Give it the full text of the
   [reviewer brief](briefs/reviewer.md), the pinned scope, and any owner-stated intent or
   constraints. Wait for its findings. If it returns no usable result, retry once. If no reviewer
   can run or the retry yields no usable result, report the review as incomplete and say why.

3. Report the scope, the findings in impact order, and any unread part of the scope. Record the
   reviewer's model and effort as the model rules require. If the reviewer found nothing, say that
   no structural issues were found in the code it read.
