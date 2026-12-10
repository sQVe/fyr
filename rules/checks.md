---
trigger: always_on
---

# Check rules

Apply these rules whenever you run a repository's checks. A repository's own rules win over them.

## Name checks by role

Find the command for each role in the repository's `AGENTS.md` when it names one, and otherwise in
the project's runner, such as the `package.json` scripts.

- **Focused checks:** lint and format of the changed files, typecheck of the changed packages, and
  the affected tests.
- **Affected tests:** the test files of the changed modules, the test files of modules that import
  them, and tests that read a changed file as data, such as a test that validates every skill file
  or every owned path.
- **Static check:** whole-repository lint, format, rules and typecheck, with no tests. When no
  single command does it, the read-only steps the repository names together are the static check,
  even when they leave out a part, such as a typecheck that also builds and writes files.
- **Full check:** the repository's check command. When it leaves out the test suite, the suite's
  command is part of the full check.

## Follow the repository first

1. Never run a command the repository forbids, whatever a skill says. A script that runs a forbidden
   command, such as a check script that calls a forbidden test script, counts as forbidden, so read
   a script before you run it. When a skill needs a forbidden command, run what is allowed, and
   report the rest as unverified with the reason.
2. Run a check the repository requires when it says to, even where a skill asks for less.
3. When the repository names no command for a role, say so. Never guess one.

## Run each check once

- Run a check once per unchanged tree. Do not rerun it after a commit that changed no files.
- After a failure, fix it. Then rerun the failed step, each step that checks a file the fix changed,
  and the steps that never ran because the chain stopped.

## Tell a failure from a check that could not run

- A check could not run only when its output shows a cause outside the change, such as expired
  credentials, a port already in use or a missing service. Any other failure is a failure, a killed
  process with no outside cause included.
- Rerun a check that could not run once, only when the cause may be gone, such as a port clash.
  Otherwise report it with its cause.

## Check a helper's work

Before you repeat a helper's claim that its work is done, run the focused checks on the tree it
returned.
