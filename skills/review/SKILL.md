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
   - Record the full base and head commit IDs, and whether the scope includes uncommitted changes.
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
   files, name it `files-<head>.md`. When a dirty or named-files report of that name exists, add
   `-2`, `-3` and so on before `.md`, so no report replaces another.
   - The author: the owner, or the name of whoever wrote the change.
   - Confirmed findings, most harmful first by the checker's rating.
   - Findings the change did not add, listed apart as existing problems.
   - Candidates the checker could not settle, each with what would settle it.
   - Candidates the checker refuted, each with its reason, so the owner can overrule it.
   - Each helper's model and effort as the model rules say to record them, and any fallback.
   - What each helper did not read, listed per helper, and any helper that failed.
   - The status: incomplete when a helper failed or either helper left a file in the scope unread,
     else complete.
   - The round, the budget and the diff size, so a follow-up round can continue from this report.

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
     nearest related changed line and say so.

8. When the scope is a range with no uncommitted changes and the change has an earlier report, run a
   follow-up round: steps 1 to 7 with these changes.
   - Previous report: the range report without `-dirty` that has this range's base, and whose head
     is the new head or its nearest ancestor. After a rebase or a new base, the one for the newest
     head in `git reflog show <branch>` that has a report. Read it with the `triage` verdicts in it.
   - Whole range: review the whole range, as the next round with the same ledger, when the previous
     report is incomplete, when its commits can no longer be read, or when the owner asks for a full
     review.
   - Scope: when the previous report has this range's base, the diff from its head to the new head.
     When the two heads are the same, report that nothing changed and stop.
   - Otherwise a rebase or a new base changed the range. Run
     `git range-diff --remerge-diff <previous base>..<previous head> <base>..<head>`. The scope is
     each commit it marks as new or changed, and the reverse of each commit it marks as dropped. The
     report lists the unchanged commits as carried over, not as reviewed again. When every commit is
     unchanged, start no helper and spend no round. Save the previous report under the new range's
     name, with every commit listed as carried over.
   - Round budget: a change gets 3 rounds, or 5 while a finding its latest report confirms is about
     security, permissions, data loss or concurrency. The count belongs to the change, not to a
     skill or a session. The first review is round 1, and each later one is one more than the
     previous report's, after a rebase too. Only the owner adds rounds. When the previous report
     shows no round left, start no helper, and reply that the budget ended, with the findings still
     open.
   - Diff growth: count the changed lines in `git diff --shortstat <base> <head>`, and compare them
     with the count round 1 recorded. Leave out work the owner asked for after round 1. When the
     fixes grew the diff by more than half, start no helper. Reply with that blocker and the
     options: cut the fixes down, or the owner allows the round.
   - Ledger: the previous report's ledger, then its Findings, Existing problems and Unsure entries
     that have no ledger number, numbered on. Each entry has its triage verdict and evidence, or
     "not triaged".
   - Prompts: each helper gets its full brief, the scope, the previous report's intent and the
     ledger. The checker gives each ledger entry that is not yet resolved a status.
   - Report: name it for the whole range, `<base>..<head>.md`, and link the previous report. List an
     entry that is still open again, in the section it came from, with its ledger number.
