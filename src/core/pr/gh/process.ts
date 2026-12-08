import { spawnSync } from 'node:child_process';

import { Context, Effect, Layer, Schema } from 'effect';

export type RunGh = (ghArguments: string[]) => string;

export class GhExitError extends Error {
  readonly exitStatus: number | null;

  constructor(message: string, exitStatus: number | null) {
    super(message);
    this.name = 'GhExitError';
    this.exitStatus = exitStatus;
  }
}

// gh exits with a status of its own when GitHub refuses a request. Any other error means gh did not
// run to the end.
export const hasGhExitStatus = (error: unknown): error is GhExitError =>
  error instanceof GhExitError && error.exitStatus !== null;

// gh ends the message of a refused REST request with its HTTP status, as in `(HTTP 422)`.
export const isRefusedByGitHub = (error: unknown): boolean =>
  error instanceof GhExitError && /\(HTTP 4\d\d\)/u.test(error.message);

const maxOutputBytes = 1_073_741_824;

export const runGhProcess: RunGh = (ghArguments) => {
  const result = spawnSync('gh', ghArguments, { encoding: 'utf8', maxBuffer: maxOutputBytes });

  if (result.error !== undefined) {
    throw new Error(`gh could not start: ${result.error.message}`);
  }

  if (result.status !== 0) {
    const detail = result.stderr.trim() || `gh exited with status ${result.status}`;

    throw new GhExitError(detail, result.status);
  }

  return result.stdout;
};

export class GhCommandError extends Schema.TaggedError<
  GhCommandError,
  { readonly brand: unique symbol }
>()('GhCommandError', { message: Schema.String, exitStatus: Schema.NullOr(Schema.Int) }) {}

// A failure with no exit status ended before gh did, as when gh could not start or a signal ended
// it.
const toGhCommandError = (error: unknown): GhCommandError => {
  const exitStatus = error instanceof GhExitError ? error.exitStatus : null;
  const message = error instanceof Error ? error.message : String(error);

  return new GhCommandError({ message, exitStatus });
};

// Runs gh through `runGh`, which a test may pass in place of the process.
export const runGhWith =
  (runGh: RunGh) =>
  (ghArguments: readonly string[]): Effect.Effect<string, GhCommandError> =>
    Effect.try({ try: () => runGh([...ghArguments]), catch: toGhCommandError });

export class Gh extends Context.Service<
  Gh,
  { readonly run: (ghArguments: readonly string[]) => Effect.Effect<string, GhCommandError> }
>()('fyr/core/pr/gh/Gh') {
  static readonly layer = Layer.succeed(Gh, { run: runGhWith(runGhProcess) });
}
