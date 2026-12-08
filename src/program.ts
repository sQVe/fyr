import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';

import * as NodeRuntime from '@effect/platform-node/NodeRuntime';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { Console, Effect, Layer } from 'effect';

import { runCli } from './cli/cli.ts';
import { Git, runGitProcess } from './core/git.ts';
import { Gh, runGhProcess } from './core/pr/gh/gh.ts';
import { findStateFolder } from './core/pr/wait/wait.ts';
import { makeWriteNowConsole, sleepProcess, writeNow } from './core/process.ts';

const findHarnessHome = (variable: string | undefined, defaultFolder: string): string => {
  const isSet = variable !== undefined && variable !== '';

  return isSet ? resolve(variable) : defaultFolder;
};

const writeEffects = { write: writeSync, sleep: sleepProcess };

const runCommandLine = (source: string): Effect.Effect<number, never, Gh> => {
  const home = homedir();
  const claudeHome = findHarnessHome(process.env.CLAUDE_CONFIG_DIR, join(home, '.claude'));
  const codexHome = findHarnessHome(process.env.CODEX_HOME, join(home, '.codex'));

  return runCli(
    process.argv.slice(2),
    {
      stdout: (text) => {
        writeNow(process.stdout.fd, text, writeEffects);
      },
      stderr: (text) => {
        writeNow(process.stderr.fd, text, writeEffects);
      },
    },
    { home, source, claudeHome, codexHome },
    {
      runGh: runGhProcess,
      runGit: runGitProcess,
      ghRepository: process.env.GH_REPO,
      makeLogFolder: () => mkdtempSync(join(tmpdir(), 'fyr-pr-feedback-')),
      sleep: sleepProcess,
      now: () => performance.now(),
      findStateFolder: () => findStateFolder(process.cwd(), process.env),
      files: {
        existsSync,
        linkSync,
        mkdirSync,
        readFileSync,
        renameSync,
        rmSync,
        writeFileSync,
      },
    },
  );
};

const endingSignals = ['SIGINT', 'SIGTERM'] as const;

// `runMain` answers SIGINT and SIGTERM on the event loop, and a synchronous command blocks the event
// loop until it ends, such as `pr wait` for minutes. So while such a command runs, the signals keep
// their default answer and end the process at once.
const withDefaultSignals = <Value, Failure, Services>(
  effect: Effect.Effect<Value, Failure, Services>,
): Effect.Effect<Value, Failure, Services> =>
  Effect.acquireUseRelease(
    Effect.sync(() =>
      endingSignals.map((signal) => {
        const listeners = process.listeners(signal);

        process.removeAllListeners(signal);

        return { signal, listeners };
      }),
    ),
    () => effect,
    (saved) =>
      Effect.sync(() => {
        for (const { signal, listeners } of saved) {
          for (const listener of listeners) {
            process.on(signal, listener);
          }
        }
      }),
  );

// Runs fyr in the process. `source` is the real path of the checkout that holds this file.
export const runProgram = (source: string): void => {
  const command = Effect.gen(function* () {
    const exitCode = yield* runCommandLine(source);

    yield* Effect.sync(() => {
      process.exitCode = exitCode;
    });
  });

  const layers = Layer.mergeAll(NodeServices.layer, Gh.layer, Git.layer);
  const console = makeWriteNowConsole(writeEffects);
  const main = withDefaultSignals(command).pipe(Effect.provideService(Console.Console, console));

  NodeRuntime.runMain(main.pipe(Effect.provide(layers)));
};
