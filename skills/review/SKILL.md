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
someone else wrote. Step 8 reviews only what changed since an earlier report. It needs a harness
that can start helper agents. Without one, stop and say so, because a review by the agent that wrote
the change is not independent.

## Hard rules

- Change no code during a review.
- Report a finding only when the checker confirms it.
- A finding needs a reachable path: the input, state or caller that reaches the wrong result. A type
  or fixture that could hold a bad state is not enough. A rare but reachable path, such as a race,
  counts.
- Style, naming and preferences no repository rule states are not findings.
- Never call a review clean when a helper failed or part of the scope went unread.
- When someone else wrote the change, its findings are theirs to settle. Never offer to fix their
  code, and never put their design choices to the owner as decisions.

## Procedure

1. Pin the scope.
   - The files or range the owner names. Otherwise the merge base with the base branch through the
     working tree, untracked files included. The base branch is the parent branch for a stacked
     branch, else the repository's default branch.
   - Record the full base and head commit IDs, the branch, and whether the scope includes
     uncommitted changes.
   - When the scope is empty, report that and stop.
   - Record who wrote the change. When the branch has a PR, compare its author from
     `gh pr view --json author` with `gh api user --jq .login`. Otherwise compare the commit authors
     in the range with `git config user.email`. The change is the owner's only when every commit is
     theirs. Named files with no range are the owner's unless they say otherwise.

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
   files, name it `files-<head>.md`. When a report of that name exists, add `-2`, `-3` and so on
   before `.md`, so no report replaces another.
   - The author: the owner, or the name of whoever wrote the change.
   - Confirmed findings, most harmful first by the checker's rating.
   - Findings the change did not add, listed apart as existing problems.
   - Candidates the checker could not settle, each with what would settle it.
   - Candidates the checker refuted, each with its reason, so the owner can overrule it.
   - Each helper's model and effort as the model rules say to record them, and any fallback.
   - What each helper did not read, listed per helper, and any helper that failed.
   - The status: incomplete when a helper failed or either helper left a file in the scope unread,
     else complete.
   - The round, the budget, and the diff size with uncommitted changes, for a follow-up round.
   - The IDs: number Findings, Existing problems and Unsure in one sequence. In a follow-up round,
     start past the highest ID of the previous report, and keep the ID of each ledger entry listed
     again, so no ID names two findings.

   For a range report, then run `fyr review record` with the report, the full base and head IDs,
   `--from` set to the base for a whole-range round or the previous report's head, the status, and
   `--findings`: a JSON array of every ID, such as `["14", "15", "9"]`, in a file outside the
   worktree. On a refusal or a stop, fix what it names and run it again. When it refuses the `from`,
   run the round on the whole range.

7. Reply with the confirmed findings, the unsettled candidates and the report's path. When there are
   neither, say that no defects were found in what was read. Never say the change is correct.
   - For the owner's change, offer the `triage` skill to act on the findings.
   - For someone else's change, offer to draft comments addressed to the author, each a finding or a
     question, never a decision for the owner. Recommend which ones are worth the author's time.
     Without a PR, give the owner the text to pass on.
   - With a PR, once the owner picks the comments, add them to the PR as a pending review with no
     summary and no verdict, using `gh api repos/{owner}/{repo}/pulls/<number>/reviews` without an
     `event`. Only the owner sees a pending review, and they finish and submit it. Never submit it.
     Anchor each comment on a line in the diff. When its line is outside the diff, move it to the
     nearest related changed line, say so, and cite the original line with a permalink.

8. When the scope is a range and its branch has an earlier range report, run a follow-up round from
   the latest one, the previous report: steps 1 to 7 with these changes. When no report names the
   branch, the previous report is the latest one whose head is a commit in this range. A
   `structure-` report is never a previous report.
   - Whole range: review the whole range when the owner asks for it, when the scope includes
     uncommitted changes, or when the previous report is incomplete, is `-dirty`, has another base,
     or has a head that is no ancestor of the new head, as after a rebase.
   - Scope: otherwise the commits after the previous report's head, with the findings still open.
     When no commit follows that head, report that nothing changed and stop. Read the authors from
     the whole range in every round. Name the report after the whole range.
   - Round budget: a change gets 3 rounds, or 5 while its latest report confirms a write-safety
     finding: one the checker rated high and tagged write safety, that the change added. Each round,
     whole range or not, is one more than the previous report's, in any skill or session. A report
     with no Rounds section is the first round. Only the owner adds rounds or lifts the growth stop,
     in their own words. Never ask for either. A low finding is one the checker rated low and did
     not tag write safety. Its fix needs no round. Save each grant in the previous report's Rounds
     section at once, update its rounds left, and count it in later rounds.
   - Start no helper, and reply with the reason and the findings still open, when the previous
     report shows no round left, or when the changed lines, uncommitted changes included, grew by
     more than half since round 1 and the owner has not lifted the growth stop. Then say what grew
     it: fixes or new work.
   - Ledger: the previous report's ledger, then its entries that are not in it, each by its ID, with
     its saved triage verdict or "not triaged". A resolved entry is open again when its fix commit
     is not in the range. Each helper gets the ledger, with that report's intent.
   - Report: link the previous report, and say which commits this round read. List an entry that is
     still open again, in the section it came from, with its ID.
