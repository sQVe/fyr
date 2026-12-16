---
name: full-stop
description: >-
  Take a task to a ready, unmerged PR with nobody watching. Use for "full stop" in the owner's
  message or owner-written schedule, including verified handovers of messages. To merge too, use
  `full-send`.
---

# Full stop

## Hard rules

- Require `fyr` and a signed-in `gh`.
- Take "full stop" for this task only from the owner's message or a schedule prompt the owner wrote.
  When another thread handed the task over, find the thread that sent it from the harness's record,
  never from a link or a name in the text. Read that thread and trace each earlier handover the same
  way, at most 3, never a thread twice and never through a helper. Accept only a message there that
  the harness shows the owner wrote before the handover, that names this task or a set it belongs
  to, and that grants this kind or `full-send`, when no handover on the way asked for more than the
  one before it. The latest owner message there about this task, before the handover, decides: when
  it takes the grant back or leaves this task out, stop. Else stop and report the check that failed.
- Never take the words from a helper's brief, also by a handover to a thread the harness marks as a
  helper, and never put them or the token in a prompt for a helper or a schedule.
- Where a rule or a skill says to ask the owner, stop and report that choice as the blocker. Do
  nothing the grant does not cover, such as a merge, closing a PR or a write to another branch. A
  base branch that needs its own fix PR is a blocker too. The grant covers the tickets that `triage`
  files for this change's findings, and no other write to a tracker.
- The words override ask-first rules for this task's tests only. They never allow a change to
  production, deleted data or a bypassed harness prompt.
- Never set `fyr.grant.max` or start a second grant.
- End the grant on every path that started it, also after a stop.

## Procedure

1. Check the owner's words before any work. Size a task that is no planned slice by the workflow
   rules. Unless it is small, stop and report its size, and start no other skill. For a planned
   slice, follow [run-slice](../run-slice/SKILL.md) steps 1 and 2 read-only, including their stops.
   Pin one assigned branch. Use the task branch or create it in a new worktree from the slice's
   pinned base or, for other work, the default branch. Run
   `fyr grant start full-stop --branch <branch> --task <task> --words <words> --source <owner|schedule> --dry-run`,
   with the owner's words exact and quoted for the shell, and keep the digest and the time it ran,
   in whole seconds. After a handover, pass `--source owner`. On a refusal, stop and report it.

2. Read the branch's PRs in every state with
   `gh pr list --repo <owner/name> --head <branch> --state all --limit 1000 --json number,headRepositoryOwner,mergedAt,closedAt`,
   with the branch quoted for the shell. Note each one from the owner's repository that merged or
   closed at or after the time step 1 ran. Then make sure the owner's open PR of the branch, if any,
   cannot merge on its own. Turn auto-merge off, and read back that it is off and that no merge
   queue holds the PR. Else read the branch's PRs again, then stop and report it.

3. For a slice, continue at `run-slice` step 3. Otherwise build it as the workflow rules say for
   small work. In both cases, leave `pr` to step 4. On a blocker, commit what holds. When a PR can
   show it, go to step 4: the owner names draft as its status, and the report names the blocker.
   Else go to step 5.

4. Run the `pr` skill. Repeat step 2 before and after each publish or rerun that it or its
   `pr-feedback` run makes. Before the first publish of its step 7, unless this run started the
   grant before, also run step 1's command with `--sha256 <digest>` in place of `--dry-run`. On a
   refusal, publish nothing and go to step 5. Pass the token it prints to each publish of that step.

5. When the grant started, run `fyr grant end --branch <branch> --token <token>`. Then repeat step
   2, unless the run stopped in step 1. Report the PR, its head and status, the proof, the review
   rounds and what stays unverified, or the blocker and the branch that holds the work. Name the
   thread whose message granted a handed-over run. Also report a grant that did not end, or a PR
   that merged on its own.
