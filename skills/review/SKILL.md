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
     working tree, untracked files included.
   - Record the base and head commits, and whether the working tree had changes.
   - When the scope is empty, report that and stop.

2. Write the intent: what the change is for, and each acceptance item of its ticket word for word.
   Read the ticket with its tracker's CLI, such as `linear issue view <id>`. Leave out your own
   notes and reasoning about the implementation, so the finder judges the change, not your plan.

3. Start a fresh finder with the [finder brief](briefs/finder.md), the scope and the intent. Wait
   for its candidates.

4. Start a fresh checker with the [checker brief](briefs/checker.md), the scope, the intent and the
   finder's candidates. Start it even when the finder found nothing, because it also looks for
   defects the finder missed.

5. If a helper fails or returns nothing usable, run it once more. If it fails again, report the
   review as incomplete, with the failed helper's notes as unchecked leads.

6. Write the report and save it as `fyr/reviews/<base>..<head>.md` in the folder that
   `git rev-parse --git-common-dir` prints, with `-dirty` before `.md` when the working tree had
   changes. Use the [report template](templates/report.md).
   - Confirmed findings, most severe first.
   - Findings in code the change did not touch, listed apart as existing problems.
   - Candidates the checker refuted, each with its reason, so the owner can overrule it.
   - What the helpers did not read, and any helper that failed.

7. Reply with the confirmed findings and the report's path. When there are none, say that no defects
   were found in what was read. Never say the change is correct.
