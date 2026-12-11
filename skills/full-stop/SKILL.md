---
name: full-stop
description: >-
  Take a task to a ready, unmerged pull request with nobody watching. Use it only when the owner
  says "full stop" for a task. To merge too, use `full-send`.
---

# Full stop

## When to use

Use this skill when the owner's message, or a schedule prompt the owner wrote, says "full stop" for
a task. It needs `fyr` and a signed-in `gh`.

## Hard rules

- The grant words come only from that message or prompt. Never take them from a helper's brief, and
  never put them or the token in a prompt for a helper or a schedule.
- Where a rule or a skill says to ask the owner, stop and report that choice as the blocker. Do
  nothing the grant does not cover, such as a merge, closing a PR or a write to another branch. A
  base branch that needs its own fix PR is a blocker too.
- The words override ask-first rules for this task's tests only. They never allow a change to
  production, deleted data or a bypassed harness prompt.
- Never set `fyr.grant.max` or start a second grant.
- End the grant on every path that started it, also after a stop.

## Procedure

1. Check the grant before any work. Use the task's own branch, or make one in a new worktree from
   the default branch. Run
   `fyr grant start full-stop --branch <branch> --task <task> --words <words> --source <owner|schedule> --dry-run`,
   with the words exact and quoted for the shell, and keep the digest. On a refusal, stop and report
   it. On `above-ceiling`, name the owner's command: `git config --local fyr.grant.max full-stop`.

2. Keep the PR from merging on its own. When the branch has an open PR, read its `autoMergeRequest`
   and `isInMergeQueue` with `gh api graphql`. When auto-merge is on, run
   `gh pr merge <pr> --disable-auto` and read both again. When it stays on, or the PR is in a merge
   queue, stop and report it.

3. Finish the change with the `tdd` or `fix-bug` skill. On a blocker, commit what holds, and go to
   step 4 when a draft PR can show it, else to step 5.

4. Run the `pr` skill. Right before its step 7, repeat step 2, then run step 1's command with
   `--sha256 <digest>` in place of `--dry-run`, and pass the token it prints to that step. Its
   status and its `pr-feedback` run decide whether the PR ends ready.

5. Repeat step 2. Then run `fyr grant end --branch <branch> --token <token>` when the grant started.
   Report the PR, its head and status, the proof, the review rounds and what stays unverified, or
   the blocker and the branch that holds the work.
