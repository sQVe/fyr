# Development

## Set up

1. Install [mise](https://mise.jdx.dev).
2. Run `mise trust mise.toml` after you open `mise.toml` and check the tools it pins. The command
   marks the file as trusted, so mise reads it.
3. Run `mise install`. It installs the Node and pnpm that `mise.toml` pins.
4. For each layer in the `layers` list of `stomme.toml`, follow the steps in `docs/<layer>.md` when
   that file exists. A layer can need tools that `mise install` does not install on every system,
   and `pnpm install` can fail without them.
5. Run `pnpm install`. It installs the `stomme` command from the `@sqve/stomme` package.
6. On the first run, commit the `pnpm-lock.yaml` that `pnpm install` writes. The CI workflow runs
   `pnpm install` because a new project has no lockfile. Once the lockfile is committed, CI can use
   `pnpm install --frozen-lockfile` and the `cache: pnpm` option of `actions/setup-node`.

## Run the full check

Run the full check before you finish a change:

```sh
pnpm run check
```

The `full_check` list in `stomme.toml` names the same command.

The check runs these steps in order and stops at the first step that fails:

1. `tsc --noEmit`
2. `stomme-style`
3. `vp fmt --check`
4. `knip`: unused files, exports and dependencies
5. `vp test`
6. `pnpm run --if-present "/^check:layer:/"`: the checks that layers add as `check:layer:<layer>`
   scripts
7. `stomme check`

Fix style and format problems with `pnpm run style:fix`.

## Run tests

Run one test file, or one test in it by name:

```sh
pnpm exec vp test run tests/skillFiles.test.ts
pnpm exec vp test run tests/skillFiles.test.ts -t "rejects a harness tool name"
```

A name that matches no test still exits 0, with every test skipped. Read the summary line to see
which tests ran.

`pnpm run test:changed` runs the tests that import changed files. `pnpm run test:coverage` writes a
coverage report to `coverage/`.

## Run mutation testing

Mutate the lines a branch changes, or whole files:

```sh
pnpm run mutation changed origin/main
pnpm run mutation audit tests/skillFiles.ts
```

The command prints a JSON report with each surviving mutant. `stryker.config.json` repeats the run
settings that `@sqve/mutation` defaults to after 0.2.0, such as a quarter of the CPU cores, until
fyr moves to that release. Incremental runs stay off: 0.2.0 does not cut an incremental report back
to the current diff, so a `changed` run can report survivors of earlier runs. `stryker.config.json`
points `tsconfigFile` at a file that does not exist, because Stryker cannot rewrite a tsconfig with
TypeScript 7.
