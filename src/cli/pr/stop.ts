import { Console, Effect } from 'effect';

import { GhCommandError, GhResponseError } from '../../core/pr/gh/gh.ts';
import { describeError } from '../output.ts';

type GhFailure = GhCommandError | GhResponseError;

export const reportStop = (command: string, message: string): Effect.Effect<number> =>
  Console.error(`fyr: pr ${command} stopped: ${message}`).pipe(Effect.as(2));

const isGhFailure = <Failure>(error: Failure): error is Extract<Failure, GhFailure> =>
  error instanceof GhCommandError || error instanceof GhResponseError;

// Ends a ported pr command on a gh failure or a defect with exit 2 and its stop message. A command
// catches its own failures before this.
export const stopOnGhFailure =
  (command: string) =>
  <Value, Failure, Services>(
    effect: Effect.Effect<Value, Failure, Services>,
  ): Effect.Effect<Value | number, Exclude<Failure, Extract<Failure, GhFailure>>, Services> =>
    effect.pipe(
      Effect.catchIf(isGhFailure, (error) => reportStop(command, error.message)),
      Effect.catchDefect((defect) => reportStop(command, describeError(defect))),
    );
