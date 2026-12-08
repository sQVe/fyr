# ADR 0007: Fyr's modules live in one import table

**Date**: 2026-12-04\
**Status**: Accepted\
**Related**: [Shared ADR 0002 (Capability modules)](../stomme/shared/adr/0002-capability-modules.md),
[Shared ADR 0003 (Owner folders, entry files, and file names)](../stomme/shared/adr/0003-owner-folders-and-file-names.md),
[Shared ADR 0004 (Roles, languages, and layers)](../stomme/shared/adr/0004-roles-languages-and-layers.md)

## Context

Fyr has a command line entry, command logic, and tools that maintain its own repository. Each needs
a clear home so contributors can find the owner of a change and see which imports are allowed.

## Decision

`src/cli/` owns argument parsing, output, and dispatch. Each capability in `src/core/` owns its
logic and the helpers it uses. Name files and module entries according to shared ADR 0003. Keep each
unit test beside the file it covers. The package keeps `src/cli.ts` as its executable so existing
checkout links keep working. That file loads `src/program.ts`, which connects the process to the CLI
module.

Fyr lists its modules in `stomme.toml`, with one row per module and one edge per allowed import.
Keep the table below in sync with that file.

| Module           | Path                         | Public files                 | May import                                                                                                                         |
| ---------------- | ---------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `cli`            | `src/cli`                    | none                         | `cli/grant`, `cli/output`, `cli/pr`, `git`, `install`, `pr/gh`                                                                     |
| `cli/digest`     | `src/cli/digest.ts`          | none                         | `digest`                                                                                                                           |
| `cli/grant`      | `src/cli/grant`              | none                         | `cli/digest`, `cli/output`, `digest`, `git`, `grant`, `lock`, `pr/gh`                                                              |
| `cli/output`     | `src/cli/output.ts`          | none                         | none                                                                                                                               |
| `cli/pr`         | `src/cli/pr`                 | none                         | `cli/digest`, `cli/output`, `digest`, `git`, `pr/feedback`, `pr/gh`, `pr/parent`, `pr/restack`, `pr/stack`, `pr/status`, `pr/wait` |
| `cliLauncher`    | `src/cli.ts`                 | none                         | `program`                                                                                                                          |
| `check/copy`     | `src/core/check/copy.ts`     | none                         | `check/git`, `process`                                                                                                             |
| `check/git`      | `src/core/check/git.ts`      | none                         | none                                                                                                                               |
| `check/snapshot` | `src/core/check/snapshot.ts` | none                         | `check/git`                                                                                                                        |
| `digest`         | `src/core/digest.ts`         | none                         | none                                                                                                                               |
| `git`            | `src/core/git.ts`            | none                         | `process`                                                                                                                          |
| `grant`          | `src/core/grant`             | none                         | `git`, `lock`, `pr/gh`                                                                                                             |
| `install`        | `src/core/install`           | none                         | none                                                                                                                               |
| `lock`           | `src/core/lock.ts`           | none                         | `process`                                                                                                                          |
| `main`           | `src/main.ts`                | none                         | none                                                                                                                               |
| `pr/events`      | `src/core/pr/events.ts`      | none                         | `pr/gh`, `pr/status`                                                                                                               |
| `pr/feedback`    | `src/core/pr/feedback`       | none                         | `digest`, `git`, `lock`, `pr/gh`                                                                                                   |
| `pr/gh`          | `src/core/pr/gh`             | `src/core/pr/gh/json.ts`     | none                                                                                                                               |
| `pr/parent`      | `src/core/pr/parent`         | none                         | `git`, `pr/gh`                                                                                                                     |
| `pr/restack`     | `src/core/pr/restack.ts`     | none                         | `git`                                                                                                                              |
| `pr/stack`       | `src/core/pr/stack`          | `src/core/pr/stack/reads.ts` | `pr/gh`                                                                                                                            |
| `pr/status`      | `src/core/pr/status.ts`      | none                         | `pr/gh`                                                                                                                            |
| `pr/wait`        | `src/core/pr/wait`           | none                         | `git`, `lock`, `pr/events`, `pr/gh`, `pr/status`, `process`                                                                        |
| `program`        | `src/program.ts`             | none                         | `cli`, `git`, `pr/gh`, `pr/wait`, `process`                                                                                        |
| `process`        | `src/core/process.ts`        | none                         | none                                                                                                                               |

`src/core/check/` groups the snapshot, copy, and Git modules that no command uses. Move a helper out
of its capability when a second capability needs it.

`src/core/pr/` groups the modules that read a pull request. Every `gh` call goes through `pr/gh`,
which also parses what `gh` prints, so the other modules get trusted values and tests pass a fake in
place of `gh`. `pr/events` compares two reads and touches no file or process. `pr/parent` reads the
parent of a branch's pull request, its stack, and the local branches and push remote that a stack
link depends on. `pr/feedback` builds the document that `fyr pr feedback` prints, and it writes the
full logs of failed jobs only through the functions its caller passes. It also checks a publish plan
against that document and the live pull request, and it reads the commits of a push through `git`.
Once an approved or validated plan passes preflight, `pr/feedback` sends its GitHub writes through
the `pr/gh` write functions and pushes with `git push`. `pr/wait` runs the loop that reads, compares
and waits, and its `store.ts` owns the saved state of a watcher. `lock` owns a lock file that one
process at a time holds, which each command that must run alone on one target takes. The launcher
imports only `node:` modules and loads `program` with a dynamic import, so it can report a checkout
whose packages are missing. `program` imports `pr/gh`, `git`, `pr/wait` and `process` to hand the
CLI the functions and services that run the real `gh` and `git`, find the state folder, sleep and
write output, and it runs the CLI with Effect's Node runtime.

`src/core/grant/` owns the grants of a clone: their store in the git folder that the worktrees
share, the rules that `fyr grant` checks before it writes one, and the check that a write under a
grant runs. It reads the repository and its default branch through `pr/gh`, the ceiling through
`git`, and takes the lock of a branch from `lock`.

`src/core/process.ts` holds what a command needs from its own process and from others. It says
whether a process has exited, which the lock of a check copy and the lock of a pull request watcher
both ask. It runs a command and returns its output, which the `git` module uses. It also sleeps
without the event loop and writes output that is whole before the write returns, because a watcher
blocks between its reads.

### Repository tooling

- `scripts/` holds repository maintenance commands and their implementation.
- `tests/` holds repository checks, such as skill validation, and support used by unit tests.

### Enforcement

The `stomme-imports` rules that `@sqve/stomme-style` load check each relative import between files
under `src/` against the table, and report a source file that no row holds. They check the role
directions only in files that are not tests. Imports of `tests/` support from a test are not
checked.

## Consequences

The role paths give Stomme a way to identify Fyr's command line and core. Capability paths show who
owns the code. Each module table change needs a matching edit here.

## Alternatives considered

Flat files under `src/` would put the command line entry, command logic, and repository tooling at
the same level. Review would have to infer ownership from individual file names.
