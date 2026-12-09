import { Effect } from 'effect';
import type { FileSystem } from 'effect';

import type { Git } from '../../core/git.ts';
import type { Lock } from '../../core/lock.ts';
import type { Gh } from '../../core/pr/gh/gh.ts';
import { waitForPullRequest } from '../../core/pr/wait/wait.ts';
import type {
  WaitCondition,
  WaitLimit,
  WaitOutcome,
  WaitRequest,
} from '../../core/pr/wait/wait.ts';
import { describeError, findLastDefect } from '../output.ts';
import type { PrArgumentHandling } from './pr.ts';
import { reportStop, stopOnGhFailure } from './stop.ts';

interface GivenOption {
  value: string | undefined;
}

type ParsedCondition = { condition: WaitCondition } | { problem: string };

type ParsedTimeout = { timeoutMinutes: number | undefined } | { problem: string };

type ParsedDeadline = { instant: number | undefined } | { problem: string };

type ParsedLimit = { limit: WaitLimit } | { problem: string };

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

const waitOptionNames: ReadonlySet<string | undefined> = new Set([
  '--until',
  '--timeout',
  '--deadline',
]);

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

// A date, a time in whole seconds and an offset, so the instant is the same on every machine.
const instantPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u;

const dateAndTimeLength = '2026-12-09T21:00:00'.length;

// Date.parse moves a day or a time past its end into the next one, as February 30 to March 2, so
// the date and time must come back unchanged from a read in UTC.
const isCalendarTime = (dateAndTime: string): boolean => {
  const instant = Date.parse(`${dateAndTime}Z`);

  return !Number.isNaN(instant) && new Date(instant).toISOString().startsWith(dateAndTime);
};

const parseInstant = (text: string): number | undefined => {
  const dateAndTime = text.slice(0, dateAndTimeLength);

  return instantPattern.test(text) && isCalendarTime(dateAndTime) ? Date.parse(text) : undefined;
};

const instantExample = '2026-12-09T21:00:00Z';

const parseDeadline = (given: GivenOption[]): ParsedDeadline => {
  const [deadline, repeat] = given;

  if (deadline === undefined) {
    return { instant: undefined };
  }

  if (deadline.value === undefined) {
    return { problem: `--deadline needs an instant, such as ${instantExample}` };
  }

  if (repeat !== undefined) {
    return { problem: '--deadline was given twice' };
  }

  const instant = parseInstant(deadline.value);

  if (instant === undefined) {
    return {
      problem:
        `'${deadline.value}' is not an instant; give a date, a time in seconds and an offset, ` +
        `such as ${instantExample}`,
    };
  }

  return { instant };
};

const parseLimit = (waitArguments: string[]): ParsedLimit => {
  const parsedTimeout = parseTimeout(findOption(waitArguments, '--timeout'));

  if ('problem' in parsedTimeout) {
    return parsedTimeout;
  }

  const parsedDeadline = parseDeadline(findOption(waitArguments, '--deadline'));

  if ('problem' in parsedDeadline) {
    return parsedDeadline;
  }

  const { timeoutMinutes } = parsedTimeout;
  const { instant } = parsedDeadline;

  if (timeoutMinutes !== undefined && instant !== undefined) {
    return { problem: 'give --timeout or --deadline, not both' };
  }

  if (timeoutMinutes !== undefined) {
    return { limit: { kind: 'timeout', minutes: timeoutMinutes } };
  }

  if (instant !== undefined) {
    return { limit: { kind: 'deadline', instant } };
  }

  return { limit: { kind: 'none' } };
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

  const parsedLimit = parseLimit(waitArguments);

  if ('problem' in parsedLimit) {
    return parsedLimit;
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
    limit: parsedLimit.limit,
  };
};

const stopWait = (error: unknown) => reportStop('wait', describeError(error));

const runPrWait: (
  request: WaitRequest,
) => Effect.Effect<number, never, Gh | Git | FileSystem.FileSystem | Lock> = Effect.fn('runPrWait')(
  function* (request: WaitRequest) {
    const outcome = yield* waitForPullRequest(request);

    return waitExitCodes[outcome];
  },
  Effect.catchTags({
    BranchPullRequestError: stopWait,
    LockHeldError: stopWait,
    OtherPullRequestError: stopWait,
    PlatformError: stopWait,
    SavedStateError: stopWait,
    StateFolderError: stopWait,
  }),
  Effect.catchCauseFilter(findLastDefect, (defect) => reportStop('wait', describeError(defect))),
  stopOnGhFailure('wait'),
);

export const runPrWaitCommand = (
  waitArguments: string[],
  { parsePullRequestNumber, reportArgumentProblem }: PrArgumentHandling,
): Effect.Effect<number, never, Gh | Git | FileSystem.FileSystem | Lock> => {
  const request = parseWaitArguments(waitArguments, parsePullRequestNumber);

  return 'problem' in request ? reportArgumentProblem(request.problem) : runPrWait(request);
};
