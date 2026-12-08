import { Cause, Console, Effect } from 'effect';
import type { FileSystem } from 'effect';
import type { PlatformError } from 'effect/PlatformError';

import type { Git } from '../../core/git.ts';
import type { LockFiles } from '../../core/lock.ts';
import type { Gh } from '../../core/pr/gh/gh.ts';
import { waitForPullRequest } from '../../core/pr/wait/wait.ts';
import type { WaitCondition, WaitOutcome, WaitRequest } from '../../core/pr/wait/wait.ts';
import { describeError } from '../output.ts';
import type { PrArgumentHandling } from './pr.ts';

interface GivenOption {
  value: string | undefined;
}

type ParsedCondition = { condition: WaitCondition } | { problem: string };

type ParsedTimeout = { timeoutMinutes: number | undefined } | { problem: string };

const waitConditions = new Map<string, WaitCondition>([
  ['ready', 'ready'],
  ['green', 'green'],
  ['any-change', 'any-change'],
]);

const waitExitCodes: Record<WaitOutcome, number> = {
  met: 0,
  merged: 0,
  closed: 1,
  'needs-action': 1,
  'timed-out': 3,
};

const waitOptionNames: ReadonlySet<string | undefined> = new Set(['--until', '--timeout']);

const isValueAt = (waitArguments: string[], index: number): boolean => {
  const word = waitArguments[index];
  const followsOption = waitOptionNames.has(waitArguments[index - 1]);

  return word !== undefined && followsOption && !word.startsWith('--');
};

const findOption = (waitArguments: string[], name: string): GivenOption[] =>
  waitArguments.flatMap((word, index) => {
    const value = isValueAt(waitArguments, index + 1) ? waitArguments[index + 1] : undefined;

    return word === name ? [{ value }] : [];
  });

const listOtherArguments = (waitArguments: string[]): string[] =>
  waitArguments.filter(
    (word, index) => !waitOptionNames.has(word) && !isValueAt(waitArguments, index),
  );

const parseCondition = (given: GivenOption[]): ParsedCondition => {
  const [until, repeat] = given;

  if (until === undefined) {
    return { condition: 'ready' };
  }

  if (until.value === undefined) {
    return { problem: '--until needs a condition: ready, green or any-change' };
  }

  if (repeat !== undefined) {
    return { problem: '--until was given twice' };
  }

  const condition = waitConditions.get(until.value);

  if (condition === undefined) {
    return { problem: `'${until.value}' is not a condition; use ready, green or any-change` };
  }

  return { condition };
};

const wholeNumberPattern = /^-?\d+$/u;

const parseTimeout = (given: GivenOption[]): ParsedTimeout => {
  const [timeout, repeat] = given;

  if (timeout === undefined) {
    return { timeoutMinutes: undefined };
  }

  if (timeout.value === undefined) {
    return { problem: '--timeout needs a number of minutes' };
  }

  if (repeat !== undefined) {
    return { problem: '--timeout was given twice' };
  }

  if (!wholeNumberPattern.test(timeout.value)) {
    return { problem: `'${timeout.value}' is not a whole number of minutes` };
  }

  const timeoutMinutes = Number(timeout.value);

  if (timeoutMinutes < 1) {
    return { problem: `'${timeout.value}' is below the smallest timeout, 1 minute` };
  }

  if (!Number.isSafeInteger(timeoutMinutes)) {
    const limit = String(Number.MAX_SAFE_INTEGER);

    return { problem: `'${timeout.value}' is above the largest timeout, ${limit} minutes` };
  }

  return { timeoutMinutes };
};

const parseWaitArguments = (
  waitArguments: string[],
  parsePullRequestNumber: PrArgumentHandling['parsePullRequestNumber'],
): WaitRequest | { problem: string } => {
  const untilOptions = findOption(waitArguments, '--until');
  const parsedCondition = parseCondition(untilOptions);

  if ('problem' in parsedCondition) {
    return parsedCondition;
  }

  const timeoutOptions = findOption(waitArguments, '--timeout');
  const parsedTimeout = parseTimeout(timeoutOptions);

  if ('problem' in parsedTimeout) {
    return parsedTimeout;
  }

  const others = listOtherArguments(waitArguments);
  const [number, extraArgument] = others;
  const unknownOption = others.find((argument) => argument.startsWith('-'));

  if (unknownOption !== undefined) {
    return { problem: `unknown option '${unknownOption}' for pr wait` };
  }

  if (extraArgument !== undefined) {
    return { problem: `unexpected argument '${extraArgument}' for pr wait` };
  }

  const parsedNumber = number === undefined ? { number } : parsePullRequestNumber(number);

  if ('problem' in parsedNumber) {
    return parsedNumber;
  }

  return {
    number: parsedNumber.number,
    condition: parsedCondition.condition,
    timeoutMinutes: parsedTimeout.timeoutMinutes,
  };
};

const reportStop = (error: { message: string }) =>
  Console.error(`fyr: pr wait stopped: ${error.message}`).pipe(Effect.as(2));

// Node's message names the call and the path, as `EACCES: permission denied, open '<path>'`.
const reportPlatformStop = (error: PlatformError) => {
  const { cause } = error.reason;
  const message = cause instanceof Error ? cause.message : error.message;

  return reportStop({ message });
};

// A lock release that throws dies after the failure that ended the watch, and Effect then makes that
// failure a defect too. The last defect says why the lock remains.
const findLastDefect = <Failure>(cause: Cause.Cause<Failure>) => {
  const latestFirst = Cause.fromReasons(cause.reasons.toReversed());

  return Cause.findDefect(latestFirst);
};

const runPrWait: (
  request: WaitRequest,
  lockFiles: LockFiles,
) => Effect.Effect<number, never, Gh | Git | FileSystem.FileSystem> = Effect.fn('runPrWait')(
  function* (request: WaitRequest, lockFiles: LockFiles) {
    const outcome = yield* waitForPullRequest(request, lockFiles);

    return waitExitCodes[outcome];
  },
  Effect.catchTags({
    BranchPullRequestError: reportStop,
    GhCommandError: reportStop,
    GhResponseError: reportStop,
    LockHeldError: reportStop,
    OtherPullRequestError: reportStop,
    PlatformError: reportPlatformStop,
    SavedStateError: reportStop,
    StateFolderError: reportStop,
  }),
  Effect.catchCauseFilter(findLastDefect, (defect) =>
    reportStop({ message: describeError(defect) }),
  ),
);

export const runPrWaitCommand = (
  waitArguments: string[],
  lockFiles: LockFiles,
  { parsePullRequestNumber, reportArgumentProblem }: PrArgumentHandling,
): Effect.Effect<number, never, Gh | Git | FileSystem.FileSystem> => {
  const request = parseWaitArguments(waitArguments, parsePullRequestNumber);

  return 'problem' in request
    ? reportArgumentProblem(request.problem)
    : runPrWait(request, lockFiles);
};
