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
- If a push, a PR write, a stack link or its recheck fails, stop and report what landed. Before a
  retry, read the remote branch, the PR and its stack, and send only what has not landed.
- Do not merge or request reviewers. Of the `gh stack` commands that write, run only `link`.

## Procedure

1. Gather the inputs.
   - The base: the parent branch for a stacked branch, else the repository's default branch, unless
     the owner names one. Find the merge base with it.
   - This branch's PR, if open: `gh pr view --json number,title,body,baseRefName,isDraft,state`.
   - The parent: none for the default branch, else the open PR whose head is the base. Stop on more
     than one: `gh api 'repos/{owner}/{repo}/pulls?head={owner}:<base>&state=open'`. With one, stop
     when `gh api repos/{owner}/{repo}/stacks` fails, or `gh stack --version` fails or is below
     0.3.0, and say to run `gh extension install --force github/gh-stack` or enable stacked PRs.
   - The parent's and this PR's stacks: `gh api repos/{owner}/{repo}/pulls/<pr> --jq .stack`. A new
     PR is in none. Stop when this PR is in a stack and its base would change, and say to use
     `gh stack`. With a parent, stop when this PR is in another stack. A PR in no stack needs a
     link, so stop when the parent's `position` is below its `size`, a local branch name is only
     digits, this PR has auto-merge on or is in a merge queue (GraphQL `autoMergeRequest`,
     `mergeQueueEntry`), or a parent in no stack does, or has another open PR's head as its base.
   - Ticket IDs from the owner's words, the branch name and the commit messages. Read each with its
     tracker's CLI, such as `linear issue view <id>`, and keep its acceptance items as the intent.

2. Commit the task's changes in logical groups, with any release note the repository requires, such
   as a `.changeset` file.

3. Make sure a review covers every commit from the merge base to the head. When no `review` skill is
   installed, count the whole range as not reviewed in step 5.
   - A report from this range is a report in `fyr/reviews/` under `git rev-parse --git-common-dir`,
     named `<merge base>..<commit>.md`, or `structure-` and that name, with full commit IDs, no
     `-dirty`, and maybe a number before `.md`. Its commit is the head or an ancestor of the head.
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
   - When no report covers the range, run the `review` skill on it. It continues from the change's
     earlier report.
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

7. Preview and ask for approval. Lead with the effects: the PR that opens or changes, its status,
   any force-push, the number of confirmed findings not marked Fixed, and how many of those triage
   marked Incorrect after the last review round, so no reviewer checked the verdict. Say whether
   `structure` ran and was complete, or why it was skipped or incomplete, the number of review
   rounds, the head the last round saw, and for each word count that rose, what you removed or why
   nothing could go. Then show the title, the full body, the base and head branches, the commits to
   push, the push command and each artifact file. For an open PR, show what changes. For a link,
   show the `gh stack link` command, the stack and position the PR gets, and that it can change any
   base in that stack. Offer to publish as ready, publish as draft, or change something, and mark
   the status from step 5. When the owner picks a status other than the one step 4 settled, go back
   to step 4 with the owner's status.

8. Publish exactly what was approved.
   - Before the push and again before the link, compare the head, the working tree, the open PR and
     step 1's stacks with the preview, and run step 1's stops. If anything changed, preview again.
   - Push the branch, then create the PR with `gh pr create --base <base> --body-file <file>`, with
     `--draft` for a draft, or update it with `gh pr edit`. Change an open PR's draft status with
     `gh pr ready`, or `gh pr ready --undo` for draft. Write the body to a scratch file first.
   - Pass `--attach <path>` for each image or video, which needs `gh` 2.99 or later and push access.
   - When the harness tracks a thread's PRs, add a PR you created, also one that joins a stack.
   - Then make step 1's link: `gh stack link <stack number> <pr>` when the parent is in a stack,
     else `gh stack link --base <parent's base> <parent's number> <pr>`. Never pass `--open`.

9. Read the PR back with `gh pr view` and compare its title, body, base, head commit and draft
   status with what was approved. After a link, compare the stack number and position, and the
   parent's base, read as in step 1, never with `gh stack view`. Expect `--attach` URLs in place of
   local artifact paths in the body. Report each difference and the PR URL.

10. When step 8 created the PR as ready or marked it ready, watch it until its checks pass. Skip the
    watch when step 4 found that the repository has no CI or that CI skips this head.
    - Note the repository that `gh repo view --json nameWithOwner` prints. Before each later wait or
      round, stop when it prints another one.
    - Run `fyr pr wait <pr> --until green --timeout <minutes>` in the background when the harness
      can, and wait for it to end. Give it what is left of 30 minutes since the first wait started,
      rounded up to a whole minute.
    - A round is one run of the `pr-feedback` skill with this PR as the PR the owner names. Wait
      again after each round while time is left. After 2 rounds, stop at the next exit 1.
    - On exit 1, stop when `gh pr view <pr> --json state` shows the PR is not open, or when the wait
      printed no `Check: failed`, `Comment`, `Review` or `Reply` line, because `pr-feedback` does
      not act on a conflict alone. Otherwise run a round.
    - Stop on exit 0, 2 or 3, or when the 30 minutes are up.
    - Before you stop with the PR open, run a round when none ran yet, unless the stop came from
      exit 2 or a changed repository. The first wait treats a review that landed before it started
      as already seen.
    - Report why the watch ended, with the last event lines.
