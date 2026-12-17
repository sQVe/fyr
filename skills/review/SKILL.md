---
name: review
description: >-
  Report confirmed defects in a change, without edits. Use it before a PR, on a teammate's PR, or
  for "is this ready". To act on findings about your own change, use `triage`. For comments on your
  open PR, use `pr-feedback`.
---

# Review

## Hard rules

- If the harness cannot start helpers, stop and say so. The author cannot review the change
  independently.
- Change no code during a review.
- Report a finding only when the checker confirms it.
- Never call a review clean when a helper failed or part of the scope went unread.
- When someone else wrote the change, its findings are theirs to settle. Never offer to fix their
  code, and never put their design choices to the owner as decisions.

## Procedure

1. Pin the scope, and check any earlier range report.
   - Use the branch, files or range the owner names. Otherwise use the merge base with the base
     branch through the working tree, untracked files included. The base branch is the parent branch
     for a stacked branch, else the repository's default branch.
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
   - Pick the tier from the whole diff before any helper starts. When unsure, take risky. A risky
     change stays risky on later rounds.
     - **Risky, at most 4 rounds:** the changed lines alter what gets written outside the worktree,
       deleted or merged, what counts as approval, sign-in, permissions or payments, a saved format,
       or what a merge check accepts. A confirmed finding that the change added and that is high or
       tagged `write safety` also makes it risky.
     - **Normal, at most 3 rounds:** the rest.
   - Pick the round. The first line that fits decides:
     1. The PR used every round its tier allows, plus each round the owner added: start no helper,
        and reply with the open findings and any commit no round read.
     2. No previous report: a **full search** of the whole range.
     3. A commit follows the last reviewed head, or a whole-range reason below holds, and the PR had
        fewer than two fix checks, plus each round the owner added: a **fix check**.
     4. The change is risky and had no second full search: a **second full search** of the whole
        range, also when the first one found nothing.
     5. Else report that nothing changed and stop.
   - Count every round of the PR, incomplete ones included, in any skill or session. The count never
     resets, also not after a rebase. A previous report with no Rounds section is round 1. Only the
     owner adds rounds, in their own words. Never ask for one. Save each grant in the previous
     report's Rounds section at once.
   - Scope of a fix check:
     - Whole-range reasons. Review the whole range (`--from <base>`) when the previous report is
       incomplete, is `-dirty` or has no JSON record, the owner asks for it, the previous intent
       omits a current acceptance criterion, the scope includes uncommitted changes, the base
       changed, or the previous head is no ancestor of the new head, as after a rebase.
     - When a commit follows, also review the whole range when the previous record lacks
       `"independent": true` or `"clean": true`, or when two reports end at the previous head.
     - Otherwise review every commit after the previous report's head (`--from <prev-head>`), its
       callers and tests, and the findings it answers.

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
   the previous report's intent in its prompt. In round 1, also start a structure reviewer with the
   full text of the [structure brief](../structure/briefs/reviewer.md), the scope and the intent.
   Skip it for a mechanical change, or for fewer than 100 changed lines outside tests, lockfiles and
   generated files. Wait for the candidates. When a helper leaves files in the scope unread, start
   its role once more on only those files, and add what it returns.

4. Start a fresh checker the same way with the full text of the [checker brief](briefs/checker.md),
   the scope, the merge base, the intent, any ledger with the previous report's intent, and the
   candidates of the finder and the structure reviewer word for word, numbered in one sequence from
   1, or from past the highest ID of the previous report. Start it even when the finder found
   nothing, because it also looks for defects the finder missed. When it leaves files in the scope
   unread, start its role once more on only those files, with the next free number and neither
   candidates nor ledger, and join the two JSON arrays.

5. If a helper's model cannot run, follow the model rules. If a helper fails in another way or
   returns nothing usable, run it once more, a finder before the checker starts. If it fails again,
   report the review as incomplete, with the failed helper's notes as unchecked leads. A failed
   structure reviewer does not make it incomplete. Name it under "Not read".

6. Write the report in the shape of the [report template](templates/report.md) and save it in
   `fyr/reviews/` inside the folder that `git rev-parse --git-common-dir` prints.
   - File name: `<base>..<head>.md` with full commit IDs (whole range even on a follow-up), adding
     `-dirty` before `.md` when the scope includes uncommitted changes, or `files-<head>.md` for
     named files. When that name exists, add `-2`, `-3` and so on before `.md`.
   - Status: `incomplete` when the finder or the checker failed, or when either of them left a file
     in the scope unread, else `complete`.
   - IDs: keep the numbers of the checker's JSON array, and list the most harmful first. Re-list
     each still-open ledger entry in the section it came from.
   - For a range report, before any fix or edit, run
     `fyr review record --report <file> --base <base> --head <head> --from <from> --status <status> --independence <kept|lost> --findings <json-file>`,
     where `--from` is `<base>` for a first or whole-range round (or the previous report's head for
     an incremental follow-up) and `<json-file>` sits outside the worktree with the checker's JSON
     array, unedited, or `[]` only when no checker run returned one. For a whole-range round, add
     `--previous <report>` with the previous report, when that report has a JSON record, so that
     this round answers its findings. Pass `kept` only when the harness says that every finder run
     was in another model family than every checker run, else `lost`. On a refusal or a stop, fix
     what it names and run it again. When it refuses `--from`, run the round on the whole range. On
     `existing-in-added-file` or `unknown-place`, correct only that origin or place in the array.
     When it refuses `--previous`, leave it out.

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
