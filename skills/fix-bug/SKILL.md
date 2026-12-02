---
name: fix-bug
description:
  Fix a reported defect at its root cause, test-first. Reproduce it, find the cause, write a test
  that fails for that cause, then make the smallest fix. Use it for "fix this bug", "this is
  broken", "it regressed", or a bug ticket. To file a bug without fixing it, use `tickets`.
---

# Fix bug

## When to use

Use this skill for a defect, a regression or broken behavior. When the owner names a bug ticket,
read it first. To record a defect without fixing it, use the `tickets` skill when the owner asks for
that.

## Hard rules

- Find the root cause before you change code. Fix the cause, not the symptom, with the smallest
  change that does it.
- Write the regression test before the fix. It must fail for the cause you found.
- After two fixes based on the same diagnosis fail, stop fixing. Write the premise they share, and
  test an observation that would come out differently if it were false.
- Undo every change made for a hypothesis the evidence ruled out, so only lines the diagnosis
  supports remain.
- Stop only when the cause stays uncertain, no reliable reproduction exists, or the fix would change
  behavior beyond the bug. Report the evidence and the decision you need, to the owner in the
  thread, or to the agent that started you when you are a delegate.

## Procedure

1. Reproduce. Find one command that shows the bug the same way on every run. If none exists, name
   the closest one you found and stop, as the hard rules say.

2. Diagnose. List hypotheses that the evidence could rule out, most likely first, and test them in
   that order. Name the root cause with the file and line that show it.

3. Fix test-first with the [tdd skill](../tdd/SKILL.md). Its first test is the regression test,
   which fails for the cause from step 2.

4. Run the reproduction command again, and confirm it now shows the right behavior.

5. Report the root cause, the regression test, the fix, and the result of the reproduction and the
   tests.
