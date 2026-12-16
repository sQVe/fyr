---
name: structure
description: >-
  Find removable complexity, scattered special cases, oversized files and logic in the wrong layer,
  and report without code edits. Run it when the owner names this skill or asks for a cleanup with
  no named scope.
---

# Structure

## Hard rules

- Start only when the owner asks for a structure review, or for a cleanup with no named scope.
- Change no code. Write only the report.

## Procedure

1. Pin the scope. Use the files, directory or commit range the owner names. For a named branch,
   review its changes from the merge base with its base branch to its tip. For a cleanup with no
   named scope, review the whole repository. With no other scope named, review from the current
   branch's merge base through the working tree, including untracked files. The base branch is the
   parent branch for a stacked branch and the default branch otherwise. Record full commit IDs for
   ranges and whether the scope includes working tree changes. Ask when a scope or base cannot be
   resolved. If the scope is empty, say so and stop.

2. Start one fresh reviewer using the model rules for size `L`. Give it the full text of the
   [reviewer brief](briefs/reviewer.md), the pinned scope, and any owner-stated intent or
   constraints. Wait for its findings. If it returns no usable result, retry once. If no reviewer
   can run or the retry yields no usable result, report the review as incomplete and say why.

3. Write the report: the scope, the branch, numbered findings in impact order under a `Findings`
   heading, and any unread part of the scope. Record the reviewer's model and effort as the model
   rules require, and the status: incomplete when the reviewer failed or left part of the scope
   unread, else complete. If the reviewer found nothing, say that no structural issues were found in
   the code it read.
   - Save it in `fyr/reviews/` in the folder that `git rev-parse --git-common-dir` prints. Name it
     `structure-<base>..<head>.md` with full commit IDs, and add `-dirty` before `.md` when the
     scope includes uncommitted changes. For named files, a directory or the whole repository, name
     it `structure-files-<head>.md`. When a report of that name exists, add `-2`, `-3` and so on
     before `.md`.
   - Reply with the findings and the report's path. For the owner's change, offer the `triage` skill
     to act on the findings.
