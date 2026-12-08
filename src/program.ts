import {
  existsSync,
  linkSync,
  mkdirSync,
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
import type { FileSystem } from 'effect';
import { SecureRandom } from 'effect/crypto';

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

const runCommandLine = (
  source: string,
): Effect.Effect<number, never, Gh | Git | FileSystem.FileSystem | SecureRandom.SecureRandom> => {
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
      temporaryFolder: tmpdir(),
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
// loop until it ends, such as `pr wait` for minutes. So while such a command runs, the listeners
// that `runMain` added are gone, and the signals end the process at once. Listeners that were there
// before the runtime started, such as one from a preload, stay.
export const withDefaultSignals = <Value, Failure, Services>(
  effect: Effect.Effect<Value, Failure, Services>,
  callerListeners: ReadonlySet<unknown>,
): Effect.Effect<Value, Failure, Services> =>
  Effect.acquireUseRelease(
    Effect.sync(() =>
      endingSignals.map((signal) => {
        const runtimeListeners = process
          .listeners(signal)
          .filter((listener) => !callerListeners.has(listener));

        for (const listener of runtimeListeners) {
          process.removeListener(signal, listener);
        }

        return { signal, runtimeListeners };
      }),
    ),
    () => effect,
    (saved) =>
      Effect.sync(() => {
        for (const { signal, runtimeListeners } of saved) {
          for (const listener of runtimeListeners) {
            process.on(signal, listener);
          }
        }
      }),
  );

// A failure that no command reports, such as a write to a full disk, ends the run with exit 2 and
// its message. The write of that message may fail too, and then the exit code alone says it.
const reportDefect = (defect: unknown) =>
  Effect.sync(() => {
    const message = defect instanceof Error ? defect.message : String(defect);

    try {
      writeNow(process.stderr.fd, `fyr: ${message}\n`, writeEffects);
    } catch {
      // stderr cannot take the message either.
    }

    return 2;
  });

export const runProgram = (source: string): void => {
  const callerListeners = new Set(endingSignals.flatMap((signal) => process.listeners(signal)));

  const command = Effect.gen(function* () {
    const exitCode = yield* Effect.suspend(() => runCommandLine(source)).pipe(
      Effect.catchDefect(reportDefect),
    );

    yield* Effect.sync(() => {
      process.exitCode = exitCode;
    });
  });

  const layers = Layer.mergeAll(
    NodeServices.layer,
    Gh.layer,
    Git.layer,
    SecureRandom.layerWebCrypto,
  );

  const console = makeWriteNowConsole(writeEffects);

  const main = withDefaultSignals(command, callerListeners).pipe(
    Effect.provideService(Console.Console, console),
  );

  NodeRuntime.runMain(main.pipe(Effect.provide(layers)));
};
