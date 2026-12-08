---
name: pr
description: >-
  Open, update or mark ready the GitHub pull request for the current branch. Use it also as the last
  step of a coding task. For comments or failing checks on an open PR, use `pr-feedback`.
---

# Pull request

## When to use

Use this skill for the branch checked out in your worktree. It needs `gh` signed in.

## Hard rules

- Push, create, edit or stack a PR, or change its draft status only after the owner approves a
  preview of that exact publication. Any change after the approval needs a new preview, unless the
  owner's answer named that exact change. A `pr-feedback` run in step 10 follows its own rules.
- Force-push only when the preview shows the force-push.
- Never commit, stash or discard changes that are not part of the task. List them in the report.
- On an update, keep title and body text you did not write in this session. Change only wrong or
  missing facts, and text the PR writing rules leave out, and show each change in the preview.
- If a push, a PR write or a stack link fails, or the recheck before the link finds a stop or a
  change that step 8 did not write, stop and report what landed. Before a retry, read the remote
  branch, the PR and its stack, and send only what has not landed.
- Do not merge or request reviewers. Of the `gh stack` commands that write, run only `link`.

## Procedure

1. Gather the inputs.
   - The base: the parent branch for a stacked branch, else the repository's default branch, unless
     the owner names one. Find the merge base with it.
   - Run `fyr pr parent <base> --json` and keep its output. Stop on exit 1, 2 or 4, and report its
     problems or its message. Its `pullRequest` is this branch's open PR, if any. Read that PR with
     `gh pr view <number> --json title,body,baseRefName,isDraft`.
   - Ticket IDs from the owner's words, the branch name and the commit messages. Read each with its
     tracker's CLI, such as `linear issue view <id>`, and keep its acceptance items as the intent.

2. Commit the task's changes in logical groups, with any release note the repository requires, such
   as a `.changeset` file.

3. Make sure a review covers every commit from the merge base to the head. When no `review` skill is
   installed, count the whole range as not reviewed in step 5.
   - A report from this range is a report that `review` or `structure` saved for the merge base and
     a commit that is the head or an ancestor of the head, with no `-dirty`.
   - Before the first round, run the `structure` skill once on the range from the merge base to the
     head. Skip it when a `review` report or a complete `structure` report from this range exists,
     when the range has fewer than 100 changed lines outside tests, lockfiles and generated files,
     or when the change is mechanical, such as a rename. After a complete run, never run `structure`
     again on this range, also after fixes.
   - While no `review` report from this range exists, act with the `triage` skill on each finding of
     the latest complete `structure` report from this range that its Triage section does not hold,
     and on each Fixed finding whose fix commit is not in the range. The first round then covers the
     fixes.
   - A complete `review` report from this range covers the range when its commit is the head, or
     when each later commit is a low fix, or fixes no finding and changes only formatter output or
     code comments that are not tool directives. A low fix is a commit that the report's Triage
     section marks Fixed for [low findings](../review/SKILL.md) only. Any other commit needs a
     round, Markdown included, because a skill or a rule is behavior.
   - When no report covers the range, run the `review` skill on it.
   - Act with the `triage` skill on each finding of the latest report that its Triage section does
     not hold. An older verdict in the ledger does not count. When triage commits a fix that needs a
     round, run `review` again. The loop ends when a report covers the range and its Triage section
     holds each of its findings.
   - The loop also ends when `review` stops without a complete report for the head, or `triage`
     stops without verdicts, such as on someone else's commits. Report the reason. Step 5 then
     counts what is left as not reviewed or not triaged. Never ask for a round, and list each
     finding held for the budget in step 7. When the owner adds a round, run `triage` again on those
     findings.

4. Pick and run the checks on the committed head, by the check rules.
   - First settle the status the PR will get: the status the owner picked in step 7, else the PR's
     current status when `pr-feedback` started this step, else draft while step 5 lists anything
     besides the checks, else ready.
   - Run the static check and the affected tests.
   - Also run the full check when CI will not run the test suite on this head, or when the change
     touches the lockfile, tool versions, or config that changes the build or tests of more than one
     package. CI will not run it when the repository has no CI, or when the test job's triggers and
     conditions skip this head, such as a draft, a skip label or a path filter.
   - Note the head commit and each result. After any later commit that changes the tree, run the
     checks again.

5. Suggest a status: draft while anything below is open, else ready.
   - A check from step 4 failed, could not run, or did not run on the head. A check the repository
     forbids does not count here.
   - Commits no review covers.
   - A confirmed or `structure` finding with no triage verdict, or one that triage marked Blocked.
   - Acceptance items from step 1 that nothing shows are met.
   - An item the owner accepted in this task does not count, such as a check failure they agreed to
     bypass, review rounds they declined, or a Blocked finding they chose to ticket.

6. Write the title and the body by the [PR writing rules](templates/writing.md). Before you list an
   item under "Not verified", check it when you can. Save images and videos in a scratch folder,
   never in the branch. Put each in the body as `![<what it shows>](<local path>)`.

7. Preview and ask for approval. Offer to publish as ready, publish as draft, or change something,
   and mark the status from step 5. When the owner picks another status than step 4 settled, go back
   to step 4 with it.
   - Lead with the effects: the PR that opens or changes, its status, any force-push, the number of
     confirmed findings not marked Fixed, and how many of those triage marked Incorrect after the
     last round.
   - Whether `structure` ran complete, or why not, the number of review rounds, the head the last
     round saw, and for each word count that rose, what you removed or why nothing could go.
   - The title, the full body, the base and head, the commits to push and the push command, each
     artifact file, and for an open PR what changes. When step 1 found a `link`, that command, the
     stack and position the PR gets, and that it can change any base in that stack.

8. Publish exactly what was approved.
   - Right before the push, and again right before the link, compare the head, the tree and the PR
     with what was approved. Run step 1's `fyr pr parent` again with `--sha256` and step 1's
     `digest`, which reports a changed parent, stack or remote. Before the push, preview again on a
     stop or on a change that this step did not write. Note the repository that
     `gh repo view --json nameWithOwner` prints.
   - Push the branch to the `remote` that `fyr pr parent` printed, then create the PR with
     `gh pr create --base <base> --head <remoteOwner>:<branch> --body-file <file>`, with `--draft`
     for a draft, or update it with `gh pr edit <number>`. Change an open PR's draft status with
     `gh pr ready <number>`, or `gh pr ready <number> --undo` for draft. Write the body to a scratch
     file first.
   - Pass `--attach <path>` for each image or video, which needs `gh` 2.99 or later and push access.
   - When the harness tracks a thread's PRs, add a PR you created, also one that joins a stack.
   - Then run the approved `link`, with the new PR's number for `<pr>`. Never pass `--open`.

9. Read the PR back with `gh pr view <number>` and compare its title, body, base, head commit and
   draft status with what was approved. After a link, compare the PR's stack and position and the
   parent's base that step 1's `fyr pr parent` now prints, never `gh stack view`. Expect `--attach`
   URLs in place of local artifact paths in the body. Report each difference and the URL.

10. Settle the PR's feedback. A round is one run of the `pr-feedback` skill with this PR as the PR
    the owner names. Before each wait or round, stop when `gh repo view --json nameWithOwner` prints
    another repository than step 8 noted.
    - When step 8 neither created the PR as ready nor marked it ready, or step 4 found that the
      repository has no CI or that CI skips this head, start no watch. Run one round when
      `fyr pr feedback <pr> --json` shows an `open` PR with an unresolved thread, then stop. On exit
      2, report its message and that no thread was read.
    - Otherwise watch it until its checks pass.
    - Run `fyr pr wait <pr> --until green --timeout <minutes>` in the background when the harness
      can, and wait for it to end. Give it what is left of 30 minutes since the first wait started,
      rounded up to a whole minute.
    - Wait again after each round while time is left. After 2 rounds, stop at the next exit 1.
    - On exit 1, stop when `gh pr view <pr> --json state` shows the PR is not open, or when the wait
      printed no `Check: failed`, `Comment`, `Review` or `Reply` line, because `pr-feedback` does
      not act on a conflict alone. Otherwise run a round.
    - Stop on exit 0, 2 or 3, or when the 30 minutes are up.
    - Before you stop with the PR open, run a round when none ran yet, unless the stop came from
      exit 2 or a changed repository. The first wait treats a review that landed before it started
      as already seen.
    - Report why the watch ended, with the last event lines.
