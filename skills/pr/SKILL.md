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

3. Check review coverage from merge base to head. Without `review`, count all commits as unreviewed.
   - A report from this range is a report that `review` or `structure` saved for the merge base and
     a commit that is the head or an ancestor of the head, with no `-dirty`.
   - Run [automatic comment cleanup](cleanup.md) even when skipping structure. Repeat after each
     batch of fixes before review or checks.
   - Run `structure` once before review. Skip it for mechanical changes, fewer than 100 changed
     lines outside tests, lockfiles and generated files, or an existing `review` or complete
     `structure` report from this range. Never repeat a complete run, even after fixes.
   - While no `review` report from this range exists, act with the `triage` skill on each finding of
     the latest complete `structure` report from this range that its Triage section does not hold,
     and on each Fixed finding whose fix commit is not in the range. The first round then covers the
     fixes.
   - A complete `review` report from this range covers the range only with its JSON record beside
     it. Its commit must be the head, or each later commit must be a low fix or fix no finding and
     change only formatter output or code comments that are not tool directives. A low fix is a
     commit that the report's Triage section marks Fixed for [low findings](../review/SKILL.md)
     only. Any other commit needs a round, Markdown included, because a skill or a rule is behavior.
   - A review must cover each criterion in scope. If its intent omits any, count the range as
     unreviewed. When no report covers the range, run `review` on it.
   - Act with the `triage` skill on each finding of the latest report that its Triage section does
     not hold, and on each ledger entry it calls resolved whose saved verdict is Blocked. An older
     verdict in the ledger does not count. When triage commits a fix that needs a round, run
     `review` again. The loop ends when a report covers the range and its Triage section holds each
     of its findings.
   - The loop also ends when `review` stops without a complete report for the head, or `triage`
     stops without verdicts, such as on someone else's commits. Report the reason. Step 5 then
     counts what is left as not reviewed or not triaged. Never ask for a round, and list each
     finding held for the budget in the report. When the owner adds a round, run `triage` again on
     those findings.

4. Pick and run the checks on the committed head, by the check rules.
   - Run the [QA skill](../qa/SKILL.md) for user-visible changes. In `pr-feedback`, stop before
     pushing if any journey failed or went untested. Report the gap. Outside `pr-feedback`, make at
     most one round of fixes with `fix-bug` for in-scope QA failures per PR run. If anything
     changed, return to step 2. Carry remaining failures to step 5.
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
   ready PR, else ready. When step 4 settled another status, go back to it with this one.
   - A check from step 4 failed, could not run, or did not run on the head. A check the repository
     forbids does not count here.
   - Commits no review covers.
   - A confirmed or `structure` finding with no triage verdict, or one that triage marked Blocked.
   - A failed or untested QA journey.
   - Unproved acceptance items. A partial PR needs proof of its own result. A closing PR needs the
     whole outcome.
   - An item the owner accepted in this task does not count, such as a check failure they agreed to
     bypass, review rounds they declined, or a Blocked finding they chose to ticket.

6. Write the title and the body by the [PR writing rules](templates/writing.md). Before you list an
   item under "Not verified", check it when you can. Put observed outcomes in Proof and failures or
   gaps in "Not verified", even on a ready PR. Start that line with `**Not verified:**` even in a
   repository template. While step 5 lists an open item, start the body with a `**Blocked:**` line.
   Else remove that line, whoever wrote it. Save images and videos in a scratch folder, never in the
   branch, and put each in the body as `![<what it shows>](<local path>)`. Under a grant, add none.

7. Publish with the status from step 5.
   - Check that the head is the one step 4 checked, else go back to step 1. Note the repository that
     `gh repo view --json nameWithOwner` prints.
   - Write a JSON plan outside the worktree: `version` 1; `repository`, the `owner/name` noted
     above; `parent`, with the `path` and `sha256` of step 1's saved output; `branch`; `base`;
     `head`, the full commit step 4 checked; `lease`, step 1's remote head or null; `pullRequest`,
     null or step 1's `number`, `title`, `isDraft` and `bodySha256`, the digest that
     `jq -j .body <pr-file> > <body-file> && sha256sum <body-file> | cut -d ' ' -f 1` prints, with
     `<body-file>` outside the worktree; and the wanted `title`, `body` and `draft`.
   - Run `fyr pr publish <plan> --dry-run`, then `fyr pr publish <plan> --sha256 <digest>`. Under a
     grant, pass `--token <token>` to both.
   - Act on the last line, `Result: <tag>`. On `drift`, go back to step 1. On `failed-call`, run the
     same command once more. On `could-not-run`, fix the call once, else stop. On `refused` or
     `needs-approval`, stop. On exit 5, run nothing again, so the owner reads the PR and decides.
     Report each stop with what the command printed.
   - When the harness tracks a thread's PRs, add a PR you created, also one that joins a stack.
   - Under a grant, run no `--attach` and no `link`: report each image or video, and the `link`
     command, as a blocker.
   - Else attach each image or video with `gh pr edit <number> --attach <path>`, which needs `gh`
     2.99 or later and push access. Then, when `link` is set, run step 1's `fyr pr parent` again
     with `--sha256` and step 1's `digest`. Stop on a stop, or on a change that this step did not
     write. Else run step 1's `link`, with the new PR's number for `<pr>`. Never pass `--open`.

8. Start the report with the body's `**Blocked:**` line, copied, if it has one. Read the PR back
   with `gh pr view <number> --json url,title,body,baseRefName,headRefOid,isDraft` and compare its
   title, body, base, head commit and draft status with what step 7 sent. After a link, compare the
   PR's stack and position and the parent's base that step 1's `fyr pr parent` now prints, never
   `gh stack view`. Expect `--attach` URLs in place of local artifact paths in the body. Report each
   write, the URL, the status, any force-push, each difference, the confirmed findings not marked
   Fixed, whether `structure` ran complete, or why not, and the number of review rounds.

9. Settle the PR's feedback with one run of the `pr-feedback` skill, with this PR as the PR the
   owner names, unless `gh repo view --json nameWithOwner` prints another repository than step 7
   noted. That run waits for the checks and loops. Except for a ready PR under a grant, when step 7
   neither created the PR as ready nor marked it ready, or step 4 found that the repository has no
   CI or that CI skips this head, start the run only when `fyr pr feedback <pr> --json` shows an
   unresolved thread. On exit 2, report its message and that no thread was read. Report how the run
   ended.
