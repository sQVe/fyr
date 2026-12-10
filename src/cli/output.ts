import { Cause, Console, Effect, PlatformError, Predicate } from 'effect';
import type { Result } from 'effect';

import { describePlatformError } from '../core/platformError.ts';

export const describeError = (error: unknown): string => {
  if (PlatformError.isPlatformError(error)) {
    return describePlatformError(error);
  }

  return error instanceof Error ? error.message : String(error);
};

// A lock release that fails dies after the failure that ended the command, and Effect then makes
// that failure a defect too. The last defect says why the lock remains.
export const findLastDefect = <Failure>(
  cause: Cause.Cause<Failure>,
): Result.Result<unknown, Cause.Cause<Failure>> => {
  const latestFirst = Cause.fromReasons(cause.reasons.toReversed());

  return Cause.findDefect(latestFirst);
};

const describeArgumentProblem = (problem: string, usage: string): string =>
  `fyr: ${problem}\n${usage}`;

export const reportArgumentProblem = (problem: string, usage: string): Effect.Effect<number> => {
  // `usage` ends with a line feed, and `Console.error` adds its own.
  const lines = describeArgumentProblem(problem, usage).slice(0, -1);

  return Console.error(lines).pipe(Effect.as(2));
};

const missingToolExitCode = 4;

// A command that could not run exits 4 when a tool it runs is not installed, and 2 otherwise.
const findStopExitCode = (stop: unknown): number => {
  const isToolMissing = Predicate.hasProperty(stop, 'isToolMissing') && stop.isToolMissing === true;

  return isToolMissing ? missingToolExitCode : 2;
};

// A platform failure reads as the system's message, as `pr wait` and `pr feedback publish` print it.
const describeStop = (error: { readonly message: string }): string =>
  PlatformError.isPlatformError(error) ? describeError(error) : error.message;

const formatStop = (command: string, message: string): string =>
  `fyr: ${command} stopped: ${message}`;

// Prints text whose describer already ends with a line feed, so Console.log does not add a blank line.
export const printLines = (text: string): Effect.Effect<void> =>
  Console.log(text.replace(/\n$/u, ''));

export const reportStop =
  (command: string, options?: { readonly exitCode?: number }) =>
  (error: { readonly message: string }): Effect.Effect<number> =>
    Console.error(formatStop(command, describeStop(error))).pipe(
      Effect.as(options?.exitCode ?? findStopExitCode(error)),
    );

// Each failure that reaches here leaves the call to fix or the command unable to run.
export const catchStops =
  (command: string, options?: { readonly exitCode?: number; readonly lastDefect?: boolean }) =>
  <Value, Services>(
    effect: Effect.Effect<Value, { readonly message: string }, Services>,
  ): Effect.Effect<Value | number, never, Services> => {
    const report = reportStop(command, options);
    const reportDefect = (defect: unknown) => report({ message: describeError(defect) });
    const caught = effect.pipe(Effect.catch(report));

    return options?.lastDefect === true
      ? caught.pipe(Effect.catchCauseFilter(findLastDefect, reportDefect))
      : caught.pipe(Effect.catchDefect(reportDefect));
  };
