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

Move a helper out of its capability when a second capability needs it.

`src/core/pr/` groups the modules that read a pull request. Every `gh` call goes through `pr/gh`,
which also parses what `gh` prints, so the other modules get trusted values and tests pass a fake in
place of `gh`. `pr/events` compares two reads and touches no file or process. `pr/parent` reads the
parent of a branch's pull request, its stack, and the local branches and push remote that a stack
link depends on. `pr/feedback` builds the document that `fyr pr feedback` prints, with the ready
verdict of `pr/status`, and it writes the full logs of failed jobs only through the functions its
caller passes. It also checks a publish plan against that document and the live pull request, and
owns the writer of a body edit. `pr/publish` checks the plan of `fyr pr publish` against a saved
`pr/parent` output and the live pull request, and runs the grant check from `grant` for a plan that
goes out under one. `publish` owns the run that publish commands share: the plan digest, the digest
of the read a plan names, the lock, the ordered send, the read back of a write, the push writer, the
field checks of a plan, the lines of a preview and its reports, and the push checks, which read
commits and the remote head through `git`. Once a plan passes preflight, it sends the GitHub writes
through the `pr/gh` write functions and pushes with `git push`. `pr/merge` runs the checks of
`fyr pr merge` and sends the merge through `pr/gh`. It takes the ready verdict from `pr/status`, the
grant check from `grant`, the merge check from `review` and the configured merge method through
`git`. `pr/wait` runs the loop that reads, compares and waits, and its `store.ts` owns the saved
state of a watcher. `lock` owns a lock file that one process at a time holds, which each command
that must run alone on one target takes. The launcher imports only `node:` modules and loads
`program` with a dynamic import, so it can report a checkout whose packages are missing. `program`
imports `pr/gh`, `git` and `process` to hand the CLI the functions and services that run the real
`gh` and `git`, sleep and write output, and it runs the CLI with Effect's Node runtime.

`src/core/grant/` owns the grants of a clone: their store in the git folder that the worktrees
share, the rules that `fyr grant` checks before it writes one, and the check that a write under a
grant runs. It reads the repository and its default branch through `pr/gh`, the ceiling through
`git`, and takes the lock of a branch from `lock`.

`src/core/review/` owns the review records of a clone: their store beside the reports in the git
folder that the worktrees share, the checks of `fyr review`, and the merge check, which says whether
the records cover a head and settle every finding. The merge check asks `pr/restack` whether a
rebase only moved a reviewed range.

`src/core/process.ts` holds what a command needs from its own process and from others. It says
whether a process has exited, which the `lock` module asks to find the holder of a lock. It runs a
command and returns its output, which the `git` module uses. It also writes output that is whole
before the write returns, and sleeps without the event loop while a pipe is full.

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
owns the code.

## Alternatives considered

Flat files under `src/` would put the command line entry, command logic, and repository tooling at
the same level. Review would have to infer ownership from individual file names.
