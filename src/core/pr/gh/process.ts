import { spawnSync } from 'node:child_process';

import { Context, Effect, Layer, Schema } from 'effect';

import { hasErrorCode } from '../../process.ts';

export type RunGh = (ghArguments: string[]) => string;

// A failure with no exit status ended before gh did, as when gh could not start or a signal ended
// it. A `RunGh` throws it, and the `Gh` service fails with it.
export class GhCommandError extends Schema.TaggedError<
  GhCommandError,
  { readonly brand: unique symbol }
>()('GhCommandError', {
  message: Schema.String,
  exitStatus: Schema.NullOr(Schema.Int),
  isToolMissing: Schema.optionalKey(Schema.Boolean),
}) {}

// gh exits with a status of its own when GitHub refuses a request. Any other error means gh did not
// run to the end.
export const hasGhExitStatus = (error: unknown): error is GhCommandError =>
  error instanceof GhCommandError && error.exitStatus !== null;

const httpStatusPattern = /\(HTTP (\d{3})\)/gu;

const firstClientError = 400;

const firstServerError = 500;

// gh ends the message of a refused REST request with its HTTP status, as in `(HTTP 422)`. The
// status holds even when a signal ended gh after it printed it.
export const httpStatusesOf = (error: unknown): number[] => {
  if (!(error instanceof GhCommandError)) {
    return [];
  }

  const matches = [...error.message.matchAll(httpStatusPattern)];

  return matches.map((match) => Number(match[1]));
};

export const isRefusedByGitHub = (error: unknown): boolean =>
  httpStatusesOf(error).some((status) => status >= firstClientError && status < firstServerError);

const maxOutputBytes = 1_073_741_824;

export const runGhProcess: RunGh = (ghArguments) => {
  const result = spawnSync('gh', ghArguments, { encoding: 'utf8', maxBuffer: maxOutputBytes });

  if (result.error !== undefined) {
    const message = `gh could not start: ${result.error.message}`;

    // spawn fails with `ENOENT` when no file on the path is named gh.
    const isToolMissing = hasErrorCode(result.error, 'ENOENT');

    throw new GhCommandError({ message, exitStatus: null, isToolMissing });
  }

  if (result.status !== 0) {
    const detail = result.stderr.trim() || `gh exited with status ${result.status}`;

    throw new GhCommandError({ message: detail, exitStatus: result.status });
  }

  return result.stdout;
};

// Runs gh through `runGh`, which a test may pass in place of the process. Any throw but a gh
// failure is a bug.
export const runGhWith =
  (runGh: RunGh) =>
  (ghArguments: readonly string[]): Effect.Effect<string, GhCommandError> =>
    Effect.suspend(() => {
      try {
        return Effect.succeed(runGh([...ghArguments]));
      } catch (error) {
        if (error instanceof GhCommandError) {
          return Effect.fail(error);
        }

        return Effect.die(error);
      }
    });

export class Gh extends Context.Service<
  Gh,
  { readonly run: (ghArguments: readonly string[]) => Effect.Effect<string, GhCommandError> }
>()('fyr/core/pr/gh/Gh') {
  static readonly layer = Layer.succeed(Gh, { run: runGhWith(runGhProcess) });
}

export const runGhCommand = (
  ghArguments: readonly string[],
): Effect.Effect<string, GhCommandError, Gh> =>
  Effect.service(Gh).pipe(Effect.flatMap((gh) => gh.run(ghArguments)));

// Runs `effect` with a Gh that `runGh` answers, for a caller that is not ported to Effect yet. It
// throws the first failure of `effect`, or else its bug as it was thrown.
export const runOnRunGh = <Value, Failure>(
  effect: Effect.Effect<Value, Failure, Gh>,
  runGh: RunGh,
): Value => Effect.runSync(effect.pipe(Effect.provideService(Gh, { run: runGhWith(runGh) })));
