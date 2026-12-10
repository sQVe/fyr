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

- Force-push only this branch. Before it, fetch and run `git cherry <new head> <remote head>`. Stop
  and ask when a `+` commit has another author. Push with
  `--force-with-lease=<branch>:<remote head>`, with the remote head you read.
- Never commit, stash or discard changes that are not part of the task. List them in the report.
- On an update, keep title and body text you did not write in this session. Change only wrong or
  missing facts, and text the PR writing rules leave out, and list each change in the report.
- If a push, a PR write or a stack link fails, or the recheck before the link finds a stop or a
  change that step 7 did not write, stop and report what landed. Before a retry, read the remote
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
     finding held for the budget in the report. When the owner adds a round, run `triage` again on
     those findings.

4. Pick and run the checks on the committed head, by the check rules.
   - First settle the status the PR will get: the status the owner named, else the PR's current
     status when `pr-feedback` started this step, else draft while step 5 lists anything besides the
     checks, else ready.
   - Run the static check and the affected tests.
   - Also run the full check when CI will not run the test suite on this head, or when the change
     touches the lockfile, tool versions, or config that changes the build or tests of more than one
     package. CI will not run it when the repository has no CI, or when the test job's triggers and
     conditions skip this head, such as a draft, a skip label or a path filter.
   - Note the head commit and each result. After any later commit that changes the tree, run the
     checks again.

5. Pick the status: the one the owner named, else ready for a PR that is ready now, else draft while
   anything below is open, else ready. When it differs from the status step 4 settled, go back to
   step 4 with it.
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

7. Publish with the status from step 5.
   - Before the push, check that the head is the one step 4 checked, and that the PR's title and
     body still match step 1's read. On a change, go back to step 1.
   - Right before the push, and again right before the link when `link` is set, run step 1's
     `fyr pr parent` again with `--sha256` and step 1's `digest`, which reports a changed parent,
     stack or remote. Before the push, go back to step 1 on a stop or on a change that this step did
     not write. Note the repository that `gh repo view --json nameWithOwner` prints.
   - Push the branch to the `remote` that `fyr pr parent` printed. Write the body to a scratch file
     first. Create the PR with
     `gh pr create --title <title> --base <base> --head <remoteOwner>:<branch> --body-file <file>`,
     with `--draft` for a draft, or, when the title or body changed, update it with
     `gh pr edit <number>` (passing only `--title` or `--body-file` for what changed). Change an
     open PR's draft status with `gh pr ready <number>`, or `gh pr ready <number> --undo` for draft.
   - Pass `--attach <path>` for each image or video, which needs `gh` 2.99 or later and push access.
   - When the harness tracks a thread's PRs, add a PR you created, also one that joins a stack.
   - Then run step 1's `link`, with the new PR's number for `<pr>`. Never pass `--open`.

8. Read the PR back with `gh pr view <number> --json url,title,body,baseRefName,headRefOid,isDraft`
   and compare its title, body, base, head commit and draft status with what step 7 sent. After a
   link, compare the PR's stack and position and the parent's base that step 1's `fyr pr parent` now
   prints, never `gh stack view`. Expect `--attach` URLs in place of local artifact paths in the
   body. Report each write, the URL, the status, any force-push, each difference, and the confirmed
   findings not marked Fixed. Also report whether `structure` ran complete, or why not, and the
   number of review rounds.

9. Settle the PR's feedback. A round is one run of the `pr-feedback` skill with this PR as the PR
   the owner names. Before each wait or round, stop when `gh repo view --json nameWithOwner` prints
   another repository than step 7 noted.
   - When step 7 neither created the PR as ready nor marked it ready, or step 4 found that the
     repository has no CI or that CI skips this head, start no watch. Run one round when
     `fyr pr feedback <pr> --json` shows an `open` PR with an unresolved thread, then stop. On exit
     2, report its message and that no thread was read.
   - Otherwise set one deadline 30 minutes from now as an ISO instant in whole seconds with offset
     (such as `2026-12-10T09:30:00Z`), and watch the PR until its checks pass.
   - Run `fyr pr wait <pr> --until green --deadline <instant>` in the background when the harness
     can, and wait for it to end.
   - Wait again with the same `--deadline` after each round while time is left. After 2 rounds, stop
     at the next exit 1.
   - Stop on exit 0, 2 or 3, or when the deadline has passed.
   - On exit 1, stop when `gh pr view <pr> --json state` shows the PR is not open, or when the wait
     printed no `Check: failed`, `Comment`, `Review` or `Reply` line, because `pr-feedback` does not
     act on a conflict alone. Otherwise run a round.
   - Before you stop with the PR open, run a round when none ran yet, unless the stop came from exit
     2 or a changed repository. The first wait treats a review that landed before it started as
     already seen.
   - Report why the watch ended, with the last event lines.
