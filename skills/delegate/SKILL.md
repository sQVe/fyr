---
name: delegate
description: >-
  Hand a piece of work to a helper agent and merge its checked commits. Use it when the piece has a
  clear outcome and a test that rejects a wrong result. To build it yourself, use `tdd` or
  `fix-bug`.
---

# Delegate

## When to use

Use this skill after design agreement, for each piece of work you could hand over. It needs a
harness that can start helper agents. Without one, build the piece yourself with `tdd` or `fix-bug`.

## Hard rules

- Hand over a piece only when you can name its observable outcome, the files the helper may change,
  and a test that would reject a plausible wrong result. Otherwise build it yourself.
- Build a piece of one behavior yourself. Briefing and checking it cost more than writing it.
- Keep design choices, bug diagnosis and changes to interfaces other code uses. Hand over a defect
  only with its root cause found and a reproduction command that shows it.
- Start each helper in its own checkout, so its work never mixes with yours.
- Accept a helper's work only after you read its diff and the focused checks pass on your own tree.

## Procedure

1. Commit your work. The helper's checkout starts from your last commit, and uncommitted changes
   stay out. Note that commit as the first base of the piece.

2. Write the acceptance items: each observable outcome and the test that would show it. For a
   defect, give the root cause and the reproduction command, and make the regression test the first
   item.

3. Start one helper with the [implementer brief](briefs/implementer.md), in its own checkout at the
   base. Give it the goal, the acceptance items, the files it may change and the base commit.
   - Pieces that share no files may run at the same time, each in its own checkout.
   - A piece that depends on another starts after you merged that one, from your new head.

4. While a helper runs, work on another piece or end your turn. Never edit the files a running
   helper owns.

5. When the helper reports, check its report against its commits:
   - the base and head commits exist, and `git merge-base --is-ancestor <base> <head>` exits 0;
   - `git log --merges <base>..<head>` prints nothing;
   - `git log --name-only --no-renames --format= <base>..<head>` lists only the files it may change;
   - each acceptance item has a test in the diff from the first base of the piece;
   - no test was weakened, skipped or deleted.

6. Apply the range to your branch with `git cherry-pick <base>..<head>`. Resolve conflicts, then run
   the focused checks on your tree. For a defect, also run its reproduction command.

7. When step 5 rejects the commits, do not cherry-pick: start one new helper from `<base>`. When
   step 6's checks fail or an acceptance item is unmet, start one new helper at your current head.
   Give it the same brief, the report and the failing output. When that one fails too, fix the piece
   yourself.

8. Report each piece: the helper's model as the model rules say, the commits you merged, the result
   of the focused checks and the fix rounds.
