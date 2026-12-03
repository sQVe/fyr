---
name: review
description:
  Find defects in a change with two fresh helper agents, a finder and a checker, and report only the
  findings the checker confirms. Use it before a PR, and for "review this branch", "review these
  files", "find bugs in this change", or "is this ready". It reports and never edits. To act on its
  findings, use `triage`. For review comments on an open PR, use `pr-feedback`.
---

# Review

## When to use

Use this skill on a branch, a commit range or named files, usually your own work before a PR. It
needs a harness that can start helper agents. Without one, stop and say so, because a review by the
agent that wrote the change is not independent.

## Hard rules

- Change no code during a review.
- Report a finding only when the checker confirms it.
- A finding needs a reachable path: the input, state or caller that reaches the wrong result. A type
  or fixture that could hold a bad state is not enough. A rare but reachable path, such as a race,
  counts.
- Style, naming and preferences no repository rule states are not findings.
- Never call a review clean when a helper failed or part of the scope went unread.

## Procedure

1. Pin the scope.
   - The files or range the owner names. Otherwise the merge base with the base branch through the
     working tree, untracked files included. The base branch is the parent branch for a stacked
     branch, else the repository's default branch.
   - Record the full base and head commit IDs, and whether the scope includes uncommitted changes.
   - When the scope is empty, report that and stop.

2. Write the intent: what the change is for, and each acceptance item of its ticket word for word.
   Take ticket IDs from the owner's words, the branch name and the commit messages, and read each
   with its tracker's CLI, such as `linear issue view <id>`. Without a ticket, or when the tracker
   cannot read it, take the intent from the owner's request and the commit messages, and say so.
   Leave out your own notes and reasoning about the implementation, so the finder judges the change,
   not your plan.

3. Start a fresh finder on the model the model rules choose for its role. Its prompt holds the full
   text of the [finder brief](briefs/finder.md), then the pinned scope and the intent from step 2.
   Never pass only a path or a summary of the brief. Wait for its candidates.

4. Start a fresh checker the same way, on the model the model rules choose for its role, with the
   full text of the [checker brief](briefs/checker.md), the scope, the intent and the finder's
   candidates word for word. Start it even when the finder found nothing, because it also looks for
   defects the finder missed.

5. If a helper's model cannot run, follow the model rules. If a helper fails in another way or
   returns nothing usable, run it once more. If it fails again, report the review as incomplete,
   with the failed helper's notes as unchecked leads.

6. Write the report with the [report template](templates/report.md) and save it in `fyr/reviews/` in
   the folder that `git rev-parse --git-common-dir` prints. Name it `<base>..<head>.md` with full
   commit IDs, and add `-dirty` before `.md` when the scope includes uncommitted changes. For named
   files, name it `files-<head>.md`. When a dirty or named-files report of that name exists, add
   `-2`, `-3` and so on before `.md`, so no report replaces another.
   - Confirmed findings, most harmful first by the checker's rating.
   - Findings the change did not add, listed apart as existing problems.
   - Candidates the checker could not settle, each with what would settle it.
   - Candidates the checker refuted, each with its reason, so the owner can overrule it.
   - Each helper's model and effort as the model rules say to record them, and any fallback.
   - What each helper did not read, listed per helper, and any helper that failed.
   - The status: incomplete when a helper failed or either helper left a file in the scope unread,
     else complete.

7. Reply with the confirmed findings, the unsettled candidates and the report's path. When there are
   neither, say that no defects were found in what was read. Never say the change is correct.
