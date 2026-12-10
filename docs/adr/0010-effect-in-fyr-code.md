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
- fyr parses its arguments by hand, as stomme does. Each command declares its spec beside its
  handler, `src/cli/cli.ts` lists them in one command table, and `parseCommand` in
  `src/cli/options.ts` reads that table for parsing, argument errors, the usage text and dispatch.
  `effect/cli` was tried and not taken: it prints its help to stdout on an argument error, words its
  errors its own way, and adds nothing fyr uses. fyr keeps `fyr: <problem>` and the usage on stderr,
  with exit 2. Stdout stays empty, except that a Publish command ends it with its result line.

### Staged port

The modules in this list do not follow the layer yet. They keep records of functions, thrown errors
and their hand-written JSON readers. The list may only shrink: a new module follows the layer from
its first commit, and a change that ports a module removes it from the list.

`git`, `process`

Every CLI command (`cli`, `cli/output`, `install`, `grant`, `review`, `cli/pr`) and every `pr/gh`
reader and writer runs on Effect services, Effect Schema and Effect's `Console`. `git` stays on the
list only while `runGitProcess` serves test helpers; `process` stays until it moves.

- **Output:** every command writes only through Effect's `Console`, its argument problems included.
  The entry provides a `Console` that writes each line in full before it returns, so a full pipe
  never holds a line back while a synchronous call blocks the event loop.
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
  `GhResponseError` for a bad response. An Effect runner runs both on the `Gh` service.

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
