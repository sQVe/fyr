import { spawnSync } from 'node:child_process';
import type { SpawnSyncReturns } from 'node:child_process';
import { env, kill } from 'node:process';
import { format } from 'node:util';

import { Result } from 'effect';
import type { Console } from 'effect';

// What a write needs of the process: a write to a file descriptor, as `writeSync` of `node:fs`
// makes it, and a pause.
export interface WriteEffects {
  write: (fileDescriptor: number, data: Uint8Array) => number;
  sleep: (milliseconds: number) => void;
}

const fullPipeRetryMilliseconds = 10;

export const hasErrorCode = (error: unknown, code: string): boolean =>
  error instanceof Error && 'code' in error && error.code === code;

// Signal 0 only asks whether the process exists. A process of another user answers `EPERM`, so only
// `ESRCH` says that it is gone.
export const processHasExited = (processIdentifier: number): boolean => {
  try {
    kill(processIdentifier, 0);

    return false;
  } catch (error) {
    return hasErrorCode(error, 'ESRCH');
  }
};

export const sleepProcess = (milliseconds: number): void => {
  const neverNotified = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));

  Atomics.wait(neverNotified, 0, 0, milliseconds);
};

// Writes all of `text` before it returns. A stream of the process queues what a pipe does not take
// at once, and the queue empties only while the event loop runs. Node sets the pipes of the process
// to answer at once, so one write may take a part of the text, or fail with `EAGAIN` on a full pipe.
export const writeNow = (fileDescriptor: number, text: string, effects: WriteEffects): void => {
  let rest: Uint8Array = Buffer.from(text);

  while (rest.length > 0) {
    try {
      const written = effects.write(fileDescriptor, rest);

      rest = rest.subarray(written);
    } catch (error) {
      if (!hasErrorCode(error, 'EAGAIN')) {
        throw error;
      }

      effects.sleep(fullPipeRetryMilliseconds);
    }
  }
};

// spawn fails with `ENOENT` when no file on the path has the name of the command.
export const isMissingCommand = (error: unknown): boolean =>
  error instanceof Error && hasErrorCode(error.cause, 'ENOENT');

// Carries the exit status, because a status such as 1 can be an answer and not an error.
export class CommandFailureError extends Error {
  readonly exitStatus: number;

  constructor(message: string, exitStatus: number) {
    super(message);
    this.name = 'CommandFailureError';
    this.exitStatus = exitStatus;
  }
}

const maxOutputBytes = 1_073_741_824;

// Node gives a signal in place of an exit status when a signal ended the command.
const describeExit = (command: string, status: number | null, signal: NodeJS.Signals | null) =>
  status === null
    ? `${command} was ended by signal ${String(signal)}`
    : `${command} exited with status ${String(status)}`;

const isPermissionDenied = (error: unknown): error is Error =>
  hasErrorCode(error, 'ERR_ACCESS_DENIED');

const commandErrors = new WeakSet<Error>();

const markCommandError = (error: Error): Error => {
  commandErrors.add(error);

  return error;
};

// True for non-exit-code failures created by `runCommandResult`, such as a signal kill or spawn
// error, so `runGitWith(runGitProcess)` maps them like `Git.layer` without catching test bugs.
export const isCommandError = (error: unknown): error is Error =>
  error instanceof Error && commandErrors.has(error);

// A spawn that the Node permission model denies throws in place of returning an error, so it is
// caught here and returned as a failure like any other command that could not start.
export const runCommandResult = (
  command: string,
  commandArguments: readonly string[],
  environment?: NodeJS.ProcessEnv,
): Result.Result<string, Error> => {
  let result: SpawnSyncReturns<string>;

  try {
    result = spawnSync(command, [...commandArguments], {
      encoding: 'utf8',
      env: { ...env, ...environment },
      maxBuffer: maxOutputBytes,
    });
  } catch (error) {
    if (isPermissionDenied(error)) {
      return Result.fail(markCommandError(error));
    }

    throw error;
  }

  if (result.error !== undefined) {
    return Result.fail(
      markCommandError(
        new Error(`${command} could not start: ${result.error.message}`, { cause: result.error }),
      ),
    );
  }

  if (result.status !== 0) {
    const detail = result.stderr.trim() || describeExit(command, result.status, result.signal);

    const failure =
      result.status === null
        ? markCommandError(new Error(detail))
        : new CommandFailureError(detail, result.status);

    return Result.fail(failure);
  }

  return Result.succeed(result.stdout);
};

export const runCommand = (
  command: string,
  commandArguments: string[],
  environment?: NodeJS.ProcessEnv,
): string => Result.getOrThrow(runCommandResult(command, commandArguments, environment));

// A console whose `log` and `error` write each line in full before they return, as `writeNow` does.
export const makeWriteNowConsole = (effects: WriteEffects): Console.Console => ({
  ...globalThis.console,
  log: (...values: unknown[]) => {
    writeNow(1, `${format(...values)}\n`, effects);
  },
  error: (...values: unknown[]) => {
    writeNow(2, `${format(...values)}\n`, effects);
  },
});
