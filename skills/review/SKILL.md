---
name: review
description: >-
  Report confirmed defects in a change, without edits. Use it before a PR, on a teammate's PR, or
  for "is this ready". To act on findings about your own change, use `triage`. For comments on your
  open PR, use `pr-feedback`.
---

# Review

## When to use

Use this skill on a branch, a commit range or named files: your own work before a PR, or a change
someone else wrote. For a range with an earlier report on the branch, step 1 reviews only what
changed since that report. It needs a harness that can start helper agents. Without one, stop and
say so, because a review by the agent that wrote the change is not independent.

## Hard rules

- Change no code during a review.
- Report a finding only when the checker confirms it.
- Never call a review clean when a helper failed or part of the scope went unread.
- When someone else wrote the change, its findings are theirs to settle. Never offer to fix their
  code, and never put their design choices to the owner as decisions.

## Procedure

1. Pin the scope, and check any earlier range report.
   - Use the files or range the owner names. Otherwise use the merge base with the base branch
     through the working tree, untracked files included. The base branch is the parent branch for a
     stacked branch, else the repository's default branch.
   - Record the full base and head commit IDs, the branch, and whether the scope includes
     uncommitted changes. When the scope is empty, report that and stop.
   - Resolve current acceptance scope by [audit](../audit/SKILL.md) step 1 on `slice/` branches even
     without supplied criteria. Use the same rule for partial ticket reviews.
   - Record who wrote the change from the whole range. When the branch has a PR, compare its author
     from `gh pr view --json author` with `gh api user --jq .login`. Otherwise compare the commit
     authors in the range with `git config user.email`. The change is the owner's only when every
     commit is theirs. Named files with no range are the owner's unless they say otherwise.
   - For a range, look in `fyr/reviews/` inside `git rev-parse --git-common-dir` for the latest
     earlier range report on this branch (or, if none names the branch, the latest whose head is a
     commit in this range). A `structure-` report is never a previous report.
   - Round budget and growth stop (when a previous report exists):
     - A change gets 3 rounds, or 5 while the previous report confirms a write-safety finding: one
       the checker rated high and tagged `write safety` that the change added. A report with no
       Rounds section is round 1. Each round, whole range or not, is one more than the previous
       report's, in any skill or session.
     - Only the owner adds rounds or lifts the growth stop, in their own words. Never ask for
       either. Save each grant in the previous report's Rounds section at once, update its rounds
       left, and count it in later rounds. A low finding is one the checker rated low and did not
       tag `write safety`; its fix needs no round.
     - Start no helper, and reply with the reason and open findings, when the previous report shows
       no round left, or when changed lines (uncommitted changes included) grew by more than half
       since round 1 and the owner has not lifted the growth stop. Say what grew it: fixes or new
       work.
   - Follow-up scope (when a previous report exists and budget allows):
     - Review the whole range when the previous intent omits a current acceptance criterion.
     - Review the whole range (`--from <base>`) when the owner asks for it, when the scope includes
       uncommitted changes, or when the previous report is incomplete, is `-dirty`, has no JSON
       record, or its record lacks `"independent": true`. Also review the whole range when the base
       changed or the previous head is no ancestor of the new head, as after a rebase.
     - Otherwise review only the commits after the previous report's head (`--from <prev-head>`).
       When no commit follows that head, report that nothing changed and stop.

2. Write the intent and, for a follow-up round, the ledger.
   - Use supplied scope to separate this contribution's criteria from later work. Give helpers only
     the former as acceptance items. Omit audit verdicts.
   - State what the change is for, and each applicable acceptance item word for word. Take ticket
     IDs from the owner's words, the branch name and the commit messages, and read each with its
     tracker's CLI, such as `linear issue view <id>`. Without a ticket, or when the tracker cannot
     read it, take the intent from the owner's request and the commit messages, and say so. Leave
     out your own notes and reasoning about the implementation, so the finder judges the change, not
     your plan.
   - For a follow-up round, build the ledger from the previous report's ledger plus its new entries,
     each by ID with its saved triage verdict or "not triaged". Reopen a resolved entry when its fix
     commit is not in the range.

3. Start a fresh finder on the model the model rules choose for its role. Put the full text of the
   [finder brief](briefs/finder.md), the pinned scope, the intent from step 2, and any ledger with
   the previous report's intent in its prompt. Wait for its candidates.

4. Start a fresh checker the same way with the full text of the [checker brief](briefs/checker.md),
   the scope, the intent, any ledger with the previous report's intent, and the finder's candidates
   word for word. Start it even when the finder found nothing, because it also looks for defects the
   finder missed.

5. If a helper's model cannot run, follow the model rules. If a helper fails in another way or
   returns nothing usable, run it once more. If it fails again, report the review as incomplete,
   with the failed helper's notes as unchecked leads.

6. Write the report in the shape of the [report template](templates/report.md) and save it in
   `fyr/reviews/` inside the folder that `git rev-parse --git-common-dir` prints.
   - File name: `<base>..<head>.md` with full commit IDs (whole range even on a follow-up), adding
     `-dirty` before `.md` when the scope includes uncommitted changes, or `files-<head>.md` for
     named files. When that name exists, add `-2`, `-3` and so on before `.md`.
   - Status: `incomplete` when a helper failed or either helper left a file in the scope unread,
     else `complete`.
   - IDs: number Findings, Existing problems and Unsure in one sequence, most harmful first by the
     checker's rating. In a follow-up round, start past the highest ID of the previous report, and
     re-list each still-open ledger entry in the section it came from with its original ID.
   - For a range report, before any fix or edit, run
     `fyr review record --report <file> --base <base> --head <head> --from <from> --status <status> --independence <kept|lost> --findings <json-file>`,
     where `--from` is `<base>` for a first or whole-range round (or the previous report's head for
     an incremental follow-up) and `<json-file>` sits outside the worktree with a JSON array of
     every ID, such as `["14", "15", "9"]`. Pass `kept` only when the harness says that the finder
     and the checker ran in different model families, else `lost`. On a refusal or a stop, fix what
     it names and run it again. When it refuses `--from`, run the round on the whole range.

7. Reply with the confirmed findings, the unsettled candidates and the report's path. When there are
   neither, say that no defects were found in what was read. Never say the change is correct.
   - For the owner's change, offer the `triage` skill to act on the findings.
   - For someone else's change, offer to draft comments addressed to the author, each a finding or a
     question, never a decision for the owner. Recommend which ones are worth the author's time.
     Without a PR, give the owner the text to pass on.
   - With a PR, once the owner picks the comments, add them as a pending review with no summary and
     no verdict, using `gh api repos/{owner}/{repo}/pulls/<number>/reviews` with `commit_id` and no
     `event` (note GitHub refuses a second pending review if one already exists). Only the owner
     sees a pending review, and they finish and submit it. Never submit it. Anchor each comment on a
     line in the diff; when its line is outside the diff, move it to the nearest related changed
     line, say so, and cite the original line with a permalink.
