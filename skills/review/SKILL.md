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
   - Pick the tier from the whole diff before any helper starts. When unsure, take the higher one. A
     tier never goes down on a later round.
     - **None:** the change holds only prose that no agent or tool reads. Say that it needs no
       review, and stop, unless the owner or `full-send` asked for one.
     - **Risky, 4 rounds:** the changed lines alter what gets written outside the worktree, deleted
       or merged, what counts as approval, sign-in, permissions or payments, a saved format, or what
       a merge check accepts. A confirmed finding that the change added and that is high or tagged
       `write safety` also makes it risky.
     - **Normal, 3 rounds:** the rest.
   - Pick the round. Round 1 is a full search of the whole range. After it come at most two fix
     checks, each for the commits after the last reviewed head. A risky change also gets one second
     full search, when no commit waits for a fix check.
     - The count belongs to the PR and never resets, in any skill or session, also after a rebase. A
       report with no Rounds section is round 1, and an incomplete round counts. A fix check that
       must read the whole range still counts as a fix check.
     - Only the owner adds rounds, in their own words. Never ask for one. Save each grant in the
       previous report's Rounds section at once, and count it in later rounds.
     - When commits wait for a fix check and none is left, or no round is left, start no helper.
       Reply with the reason and the open findings.
   - Scope of a fix check:
     - Review the whole range (`--from <base>`) when the previous report is incomplete, is `-dirty`
       or has no JSON record, or when its record lacks `"independent": true` or `"clean": true`.
       Also do so when the owner asks for it, when the previous intent omits a current acceptance
       criterion, when the scope includes uncommitted changes, when the base changed, or when the
       previous head is no ancestor of the new head, as after a rebase.
     - Otherwise review every commit after the previous report's head (`--from <prev-head>`), its
       callers and tests, and the findings it answers.
   - When no commit follows the previous report's head and no second full search is due, report that
     nothing changed and stop.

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
   generated files. Wait for the candidates.

4. Start a fresh checker the same way with the full text of the [checker brief](briefs/checker.md),
   the scope, the merge base, the intent, any ledger with the previous report's intent, and the
   candidates of the finder and the structure reviewer word for word, numbered in one sequence.
   Start it even when the finder found nothing, because it also looks for defects the finder missed.

5. When the finder or the checker leaves files in the scope unread, start the same role again on
   only those files before the next step, and add what it returns. Give the checker any new finder
   candidates too. If a helper's model cannot run, follow the model rules. If a helper fails in
   another way or returns nothing usable, run it once more. If it fails again, report the review as
   incomplete, with the failed helper's notes as unchecked leads. A failed structure reviewer does
   not make it incomplete. Name it under "Not read".

6. Write the report in the shape of the [report template](templates/report.md) and save it in
   `fyr/reviews/` inside the folder that `git rev-parse --git-common-dir` prints.
   - File name: `<base>..<head>.md` with full commit IDs (whole range even on a follow-up), adding
     `-dirty` before `.md` when the scope includes uncommitted changes, or `files-<head>.md` for
     named files. When that name exists, add `-2`, `-3` and so on before `.md`.
   - Status: `incomplete` when the finder or the checker failed, or when a file in the scope is
     still unread, else `complete`.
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
