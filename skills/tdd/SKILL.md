---
name: tdd
description: >-
  Add or change behavior in code, test-first. Use it for every such change, also when the user does
  not ask for tests. For a defect, use `fix-bug`.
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
   inputs that would also fail the closest wrong implementation, not only the stub. For a number, a
   size or a list, also try zero, a negative, a fraction, empty and a value past each limit, where
   the type allows them.

   When a property-test trigger in the coding rules holds and the change adds or changes kept state,
   first write two sentences from the request, not from your code: what identifies each item and
   what may repeat, and what must always hold. Test each with the call order that would break it. A
   test that passes at once defends behavior the change keeps. Break that behavior on purpose, see
   the test fail, restore it, and then test the changed behavior red. A test that passes against a
   stub defends nothing yet: change the stub until the test fails on its assertion.

2. Run only that test, by file and name. Confirm the summary shows exactly that test failing, and
   read the failure message. If it fails for another reason than the missing behavior, fix the test
   and run it again.

3. Write the smallest change that makes the test pass. Run the same test again until it passes,
   without widening or narrowing the selection. Confirm the summary shows that test ran and passed.

4. Refactor the code and the test while it stays green. Format the changed files.

5. Repeat from step 1 for the next behavior.

6. When the behaviors are done, run the focused checks once, by the check rules. The affected tests
   include the test files of every module that imports a changed module.

7. If the repository has a mutation command, run it once on the lines the branch changed, such as
   `mutation changed <merge base>`, never on whole files. For each surviving mutant, add the test
   that kills it, or simplify the code it points at. A new test counts as red when it kills its
   mutant. If no caller could see the mutant's change, such as a log line nothing reads, leave it
   and list it. After one round of fixes, run the mutation command and the focused checks once more.
   A rerun after a mutation run that could not run counts as that one more run.

8. Report each test you added, the failure you saw and the code it failed against: the stub, the
   unfixed code, a mutant or a deliberate break. Report each sentence from step 1 with the test that
   defends it. Report the last result of the focused checks and the mutation command, each check
   that could not run with its cause, and the mutants that still survive.
