import type { Effect } from 'effect';

import { catchStops, describeError, reportStop } from '../output.ts';

export const reportPrStop = (command: string, error: unknown): Effect.Effect<number> =>
  reportStop(`pr ${command}`, { exitCode: 2 })({ message: describeError(error) });

// Ends a pr command on any typed failure or defect with exit 2 and its stop message.
export const catchPrStops =
  (command: string, options?: { readonly lastDefect?: boolean }) =>
  <Value, Services>(
    effect: Effect.Effect<Value, { readonly message: string }, Services>,
  ): Effect.Effect<Value | number, never, Services> =>
    catchStops(`pr ${command}`, { exitCode: 2, ...options })(effect);
