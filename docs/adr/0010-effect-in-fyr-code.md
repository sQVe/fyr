# ADR 0010: Use Effect for errors and services in fyr's code

**Date**: 2026-12-08\
**Status**: Accepted\
**Related**: [Shared ADR 0012 (Effect for errors and services under the `effect` layer)](../stomme/shared/adr/0012-effect-mechanism.md),
[ADR 0002 (A harness-neutral CLI with skills)](./0002-a-harness-neutral-cli-with-skills.md)

## Context

fyr's CLI reads pull requests through `gh`, runs `git`, writes files and waits on processes. Each
command must report a failure in a way its caller can read, and the commands that are planned next,
such as a publish engine and a restack, add more reads, writes, retries and locks. The commands so
far pass side effects as records of functions and throw plain errors, so a signature does not show
what a function can fail with or which effects it reaches.

fyr is one package, so a layer that applies to a package applies to all of `src/`. The code cannot
move to Effect in one change without a long freeze on every command. stomme, whose shared rules fyr
follows, already runs its own CLI on Effect under the same layer.

fyr runs from a checkout: `~/.local/bin/fyr` links to `src/cli.ts`, and `node` runs it directly.
Before this decision the command imported only `node:` modules, so a checkout ran without
`pnpm install`. Effect is a runtime dependency, so the checkout now needs its packages installed.

## Decision

fyr selects stomme's `effect` layer in `stomme.toml`, so all of `src/` follows shared ADR 0012 and
the [Effect guide](../stomme/layers/effect/guide.md), through a staged port.

### Version

- fyr uses Effect major version 4, with `effect`, `@effect/platform-node`, `@effect/vitest` and
  `@effect/tsgo` pinned to the versions stomme pins. A new major version needs an edit of this ADR.
- The `typecheck` script runs `effect-tsgo tsc --noEmit` in place of `tsc`, so the full check fails
  on Effect's diagnostics too.

### What moves to Effect

- A function that runs `gh` or `git`, touches a file, or fails in a way its caller handles returns
  an `Effect`. It reaches `gh` through the `Gh` service, `git` through the `Git` service and files
  through Effect's `FileSystem`.
- Pure rules, such as the verdict of `fyr pr status`, stay plain TypeScript and take decoded values.
- The process entry provides the layers once and runs the program with `NodeRuntime.runMain`.
- fyr parses its arguments by hand, as stomme does. A move to `effect/cli` needs a spike first and
  an edit of this ADR.

### Staged port

The modules in this list do not follow the layer yet. They keep records of functions, thrown errors
and their hand-written JSON readers. The list may only shrink: a new module follows the layer from
its first commit, and a change that ports a module removes it from the list.

`check/copy`, `check/git`, `check/snapshot`, `cli`, `cli/output`, `cli/pr`, `git`, `install`,
`pr/feedback`, `pr/gh`, `pr/parent`, `pr/restack`, `pr/stack`, `process`

A listed module may already hold ported parts, such as the `pr status` and `pr wait` commands in
`cli/pr`. The read of `pr feedback` is ported in `cli/pr` and `pr/feedback`, and
`pr feedback publish` takes its lock through the `Lock` service and runs its other steps unported.
In `pr/gh`, the `Gh` service and the readers of the repository, pull requests, checks, workflow
runs, reviews, threads, permissions and base changes are ported. Its writes and the hand-written
JSON readers in `json.ts`, which `pr/stack` and `pr/parent` use, are not. An unported command runs
inside the Effect program as one synchronous step and keeps its output and exit codes, except for a
failure it does not report, which the defects rule below covers.

- **Output:** a ported command writes only through Effect's `Console`, its argument problems
  included. The entry provides a `Console` that writes each line in full before it returns, as the
  `CliOutput` record does, so a full pipe never holds a line back while a synchronous call blocks
  the event loop. `CliOutput` goes when the last command that uses it is ported.
- **Signals:** while the program runs, the SIGINT and SIGTERM listeners that `runMain` added are
  gone, so the signals end the process at once, because a blocked event loop never runs those
  listeners. A listener that was there before the runtime started, such as one from a preload,
  stays. The wrapper in `src/program.ts` that does this stays while any step or the `Gh` or `Git`
  layer blocks the event loop. The port that makes both layers async removes it, so that finalizers,
  such as the release of the `pr wait` lock, run on a signal.
- **Defects:** a failure that no command reports, such as a write to a full disk, ends the run with
  `fyr: <message>` on stderr and exit 2.
- **Readers of `gh`:** a ported reader splits into pure steps: one that returns the arguments for
  `gh`, and one that parses the output, with Effect Schema when it is JSON, and returns a
  `GhResponseError` for a bad response. An Effect runner runs both on the `Gh` service. Until every
  caller of a reader is ported, a synchronous runner runs the Effect runner with `Effect.runSync`,
  on a `Gh` built from `RunGh`. It is the edge where an unported caller enters Effect code. It
  throws what the Effect runner fails with, and a bug as it was thrown. The change that ports the
  last caller of a reader removes its synchronous runner.

### The entry

`src/cli.ts` imports only `node:` modules, and it loads the rest of the program with a dynamic
import. When a package is missing, it prints that `pnpm install` must run in the checkout and exits
2, without a stack trace. `fyr install --check` fails when an installed runtime dependency of the
checkout is missing or has a version other than its pin.

## Consequences

### Positive

- A signature of ported code shows its failures and its side effects, and the compiler checks both.
- Later commands, such as the publish engine, are written in Effect once.
- fyr's code follows the same layer as stomme's CLI.

### Negative

- Every checkout that runs fyr needs `pnpm install`, after each change to the dependencies too.
- Loading Effect adds to the start time of every `fyr` command.
- Until the list is empty, the code follows two mechanisms, one per module.
- Effect is a large dependency, and its major versions rename API.

## Alternatives considered

### Keep the default mechanisms

Records of functions and thrown errors, as the code had. Rejected because the planned commands add
retries, locks and ordered writes, and their failures would stay invisible in the signatures.

### Port every module in one change

Rejected because the change would touch every command at once and hold back all other CLI work until
it lands.

### Bundle the dependencies into the checkout

Commit a built file that holds Effect, so a checkout runs without `pnpm install`. Rejected because
the checkout would carry a build step and a generated file, and `node` could no longer run the
TypeScript sources directly.
