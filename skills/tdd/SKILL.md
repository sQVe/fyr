---
name: tdd
description:
  Change behavior test-first. Write a test that fails for the right reason, make it pass, refactor,
  then run the affected tests. Use it for any code change that adds or changes behavior, and for
  "write a test first", "do TDD", or "red, green, refactor". For a reported defect, use `fix-bug`,
  which follows this cycle after it finds the root cause.
---

# TDD

## When to use

Use this skill for every change to behavior. Skip it for a change no caller can observe, such as a
rename, a comment or formatting. It needs the repository's way to run one test file and one test by
name, which its development guide or `AGENTS.md` gives.

## Hard rules

- Write the test before the code it tests.
- A test is red only when it ran and failed on its assertion. A test that was skipped, did not match
  the name you gave, or failed to load or compile proves nothing. Read the runner's summary line,
  not only its exit code: a name that matches no test passes with every test skipped.
- Never weaken an assertion, skip a test or delete one to make the code pass.
- Give each test a name that is unique in its file and says the behavior it defends.

## Procedure

1. Write one test for the next behavior, next to the code it tests, importing the production module
   the normal way. If what the test calls does not exist yet, add a stub with the signature the test
   uses and a placeholder result, so the test loads, compiles and fails on its assertion. Choose
   inputs that would also fail the closest wrong implementation, not only the stub.

2. Run only that test, by file and name. Confirm the summary shows exactly that test failing, and
   read the failure message. If it fails for another reason than the missing behavior, fix the test
   and run it again.

3. Write the smallest change that makes the test pass. Run the same test again until it passes,
   without widening or narrowing the selection.

4. Refactor the code and the test while it stays green. Format the changed files.

5. Repeat from step 1 for the next behavior.

6. When the behaviors are done, run every test file the change touches, plus the test files of the
   modules that import the changed code. Leave the full check to the commit or the PR.

7. If the repository has a mutation command, run it on the changed files. For each surviving mutant,
   add the test that kills it, or simplify the code it points at. If no caller could see the
   mutant's change, such as wording or layout, leave it and list it. Stop after one round of fixes
   and list what still survives.

8. Report which tests you added, that you saw each one fail before it passed, and the result of the
   last run of step 6.
