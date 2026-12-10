import { Context, Effect, Layer, Result, Schema } from 'effect';

import {
  CommandFailureError,
  isCommandError,
  isMissingCommand,
  runCommandResult,
} from '../../process.ts';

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

const toGhCommandError = (error: Error): GhCommandError => {
  const exitStatus = error instanceof CommandFailureError ? error.exitStatus : null;
  const isToolMissing = isMissingCommand(error);

  return new GhCommandError({
    message: error.message,
    exitStatus,
    ...(isToolMissing ? { isToolMissing: true } : {}),
  });
};

const runGhResult = (ghArguments: readonly string[]): Result.Result<string, GhCommandError> => {
  const result = runCommandResult('gh', ghArguments);

  return Result.mapError(result, toGhCommandError);
};

export const runGhProcess: RunGh = (ghArguments) => Result.getOrThrow(runGhResult(ghArguments));

const isGhFailure = (error: unknown): error is Error =>
  error instanceof CommandFailureError || isCommandError(error);

// Runs gh through `runGh`, which a test may pass in place of the process. A `GhCommandError`, a
// `CommandFailureError`, or a command start/signal error from `runCommandResult` fails in the error
// channel; any other throw is a bug and becomes a defect.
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

        if (isGhFailure(error)) {
          return Effect.fail(toGhCommandError(error));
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
