---
name: pr
description: >-
  Open, update or mark ready the GitHub pull request for the current branch. Use it also as the last
  step of a coding task. For comments or failing checks on an open PR, use `pr-feedback`.
---

# Pull request

## Hard rules

- Use the checked-out branch, signed-in `gh` and `jq`.
- Force-push only this branch. Before it, fetch and run `git cherry <new head> <remote head>`. Stop
  and ask when a `+` commit has another author.
- Never commit, stash or discard changes that are not part of the task. List them in the report.
- On an update, keep title and body text you did not write in this session. Change only wrong or
  missing facts, and text the PR writing rules leave out, and list each change in the report.
- If an attach or a stack link fails, or the recheck before the link finds a stop or a change that
  step 7 did not write, stop and report what landed. Before a retry, read the PR and its stack, and
  send only what has not landed.
- While step 5 lists an open item, start every report, also after a stop, with
  `**Blocked:** <wrong result>. <what clears it>.` for the most harmful one. Then list each open
  item the body leaves out. Never put them in the PR.
- Do not merge or request reviewers. Of the `gh stack` commands that write, run only `link`.

## Procedure

1. Gather the inputs.
   - Find the merge base with the owner's base, else the stack parent or default branch.
   - Save `fyr pr parent <base> --json > <file>`, at an absolute path outside the worktree. Stop on
     exit 1, 2 or 4, and report its problems or its message. Its `pullRequest` is this branch's open
     PR, if any. Read that PR once, with
     `gh pr view <number> --json title,body,baseRefName,isDraft > <pr-file>`, at an absolute path
     outside the worktree.
   - For its `remote`, save
     `git ls-remote "$(git remote get-url --push <remote>)" 'refs/heads/<branch>' > <heads-file>`,
     at an absolute path outside the worktree, and stop when it fails. The remote head is the commit
     that `awk -v ref='refs/heads/<branch>' '$2 == ref { print $1 }' <heads-file>` prints, or none.
     Quote the branch for the shell.
   - On `slice/` branches resolve the [source](../run-slice/SKILL.md). Read current criteria and
     rollout conditions there. Never recover requirements from PR text.
   - Ticket IDs from the owner's words, the branch name and the commit messages. Read each with its
     tracker's CLI, such as `linear issue view <id>`, and keep its acceptance items as the intent.
   - Resolve scope by [audit](../audit/SKILL.md) step 1 when criteria apply. Give review this PR's
     criteria and distinguish remaining work.

2. Commit the task in logical groups with any required release note.

3. Check review coverage from merge base to head. A change that holds only prose no agent or tool
   reads needs no review, unless `full-send` asks for one. Without `review`, count all commits as
   unreviewed.
   - A report from this range is a report that `review` saved for the merge base and a commit that
     is the head or an ancestor of the head, with no `-dirty`.
   - Run [automatic comment cleanup](cleanup.md) on every change. Repeat after each batch of fixes
     before review or checks.
   - The JSON records cover the range only when
     `fyr review status --base <merge-base> --head <head>` exits 0, or 1 but not `unreviewed-head`,
     and a risky change has a complete report of its second full search. On exit 2, fix the call
     once, else count all commits as unreviewed.
   - Without a grant, a complete report with its JSON record also covers an `unreviewed-head` when
     its round only lost independence, or each later commit fixes no finding and changes only
     formatter output or non-directive comments. Other commits, Markdown included, need a round.
   - Act with `triage` on each finding of the latest report that its Triage section does not hold or
     marks Fixed in a commit the head lacks, and on the finding an `untriaged-finding` result names.
     An older verdict in the ledger does not count. Always triage before the next round.
   - A review must cover each criterion in scope. If its intent omits any, count the range as
     unreviewed. When no report covers the range, run `review` on it. Repeat triage and `review`
     while triage commits a fix or a second full search is due. The loop ends when a report covers
     the range and its Triage section holds each of its findings.
   - The loop also ends when `review` stops without a complete report for the head, or `triage`
     stops without verdicts, such as on someone else's commits. Report the reason. Step 5 then
     counts what is left as not reviewed or not triaged. Never ask for a round. In the report, list
     each finding held because no fix check is left. When the owner adds a round, run `triage` again
     on those findings.

4. Pick and run the checks on the committed head, by the check rules.
   - Run the [QA skill](../qa/SKILL.md) for user-visible changes. In `pr-feedback`, stop before
     pushing if any journey failed or went untested. Report the gap. Outside `pr-feedback`, make at
     most one round of fixes with `fix-bug` for in-scope QA failures per PR run, and none when no
     fix check is left. If anything changed, return to step 2. Carry remaining failures to step 5.
   - Settle the status the PR will get: the status the owner named, else the PR's current status
     when `pr-feedback` started this step, else draft while step 5 lists anything besides the
     checks, else ready.
   - Run the static check and affected tests.
   - Also run the full check when CI will not run the test suite on this head, or when the change
     touches the lockfile, tool versions, or config that changes the build or tests of more than one
     package. CI will not run it when the repository has no CI, or when the test job's triggers and
     conditions skip this head, such as a draft, a skip label or a path filter.
   - For acceptance criteria, run [audit](../audit/SKILL.md) on the committed head to publish.
   - Record head and results. Always repeat step 4 on every new head, but reuse project checks for
     an unchanged tree.

5. Pick the status: the one the owner named, else draft while anything below is open, even for a
   ready PR, else ready. When step 4 settled another, run step 4's checks for this one.
   - A check from step 4 failed, could not run, or did not run on the head. A check the repository
     forbids does not count here.
   - Commits no review covers, when step 3 asks for one.
   - A confirmed or unsure finding with no triage verdict, or one that triage marked Blocked. Under
     a grant, also any result of `fyr review status` but `settled`, when step 3 asks for a review.
   - A failed or untested QA journey.
   - Unproved acceptance items. A partial PR needs proof of its own result. A closing PR needs the
     whole outcome.
   - An item the owner accepted in this task does not count, such as a check failure they agreed to
     bypass, review rounds they declined, or a Blocked finding they chose to ticket.

6. Write the title and the body by the [PR writing rules](templates/writing.md). Before you list an
   item under "Not verified", check it when you can. Put observed outcomes in Proof and failures or
   gaps in "Not verified", even on a ready PR. Start that line with `**Not verified:**` even in a
   repository template. Remove a `**Blocked:**` line that an earlier body holds. Save images and
   videos outside the branch. Put each in the body as `![<what it shows>](<local path>)`, but none
   under a grant.

7. Publish with the status from step 5.
   - Check that the head is the one step 4 checked, else go back to step 1. Note the repository that
     `gh repo view --json nameWithOwner` prints.
   - Write a JSON plan outside the worktree: `version` 1; `repository`, the `owner/name` noted
     above; `parent`, with the `path` and `sha256` of step 1's saved output; `branch`; `base`;
     `head`, the full commit step 4 checked; `lease`, step 1's remote head or null; `pullRequest`,
     null or step 1's `number`, `title`, `isDraft` and `bodySha256`, the digest that
     `jq -j .body <pr-file> > <body-file> && sha256sum <body-file> | cut -d ' ' -f 1` prints, with
     `<body-file>` outside the worktree; and the wanted `title`, `body` and `draft`.
   - Run `fyr pr publish <plan> --dry-run`. On `Verification files: unknown`, fetch the base from
     the remote of `repository` and run it again. Put each `Verification file:` path under
     `**Verification files:**`, or what stays unknown under "Not verified". Rerun after a change,
     then run it with `--sha256 <digest>` instead. Under a grant, pass `--token <token>` to both.
   - Act on the last line, `Result: <tag>`. On `drift`, go back to step 1. On `failed-call`, run the
     same command once more. On `could-not-run`, fix the call once, else stop. On `refused` or
     `needs-approval`, stop. On exit 5, run nothing again, so the owner reads the PR and decides.
     Report each stop with what the command printed.
   - When the harness tracks a thread's PRs, add a PR you created, also one that joins a stack.
   - Under a grant, run no `--attach` and no `link`: report each file and command as a blocker.
   - Else attach each image or video the body lacks with `gh pr edit <number> --attach <path>` (`gh`
     2.99 or later, push access). Then, when `link` is set, run step 1's `fyr pr parent` again with
     `--sha256` and step 1's `digest`. Stop on a stop, or on a change that this step did not write.
     Else run step 1's `link`, with the new PR's number for `<pr>`. Never pass `--open`.

8. Read the PR back with `gh pr view <number> --json url,title,body,baseRefName,headRefOid,isDraft`
   and compare its title, body, base, head commit and draft status with what step 7 sent. After a
   link, compare the PR's stack and position and the parent's base that step 1's `fyr pr parent` now
   prints, never `gh stack view`, then go back to step 1 once for the new base. Go back to step 1
   too when the report's verification lines differ from the preview's. Expect `--attach` URLs in
   place of local artifact paths in the body. Report each write, the URL, the status, any
   force-push, each difference, any touched or unknown verification files (omit when none), the
   confirmed findings not marked Fixed, and the review rounds.

9. Settle the PR's feedback with one run of the `pr-feedback` skill, with this PR as the PR the
   owner names, unless `gh repo view --json nameWithOwner` prints another repository than step 7
   noted. That run waits for the checks and loops. Except for a ready PR under a grant, when step 7
   neither created the PR as ready nor marked it ready, or step 4 found that the repository has no
   CI or that CI skips this head, start the run only when `fyr pr feedback <pr> --json` shows an
   unresolved thread. On exit 2, report that message and that no thread was read. Report the end.
