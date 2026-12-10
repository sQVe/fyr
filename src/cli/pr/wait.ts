import { Effect } from 'effect';
import type { FileSystem } from 'effect';
import type { SecureRandom } from 'effect/crypto';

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
import { parseOptions } from '../options.ts';
import { findLastDefect } from '../output.ts';
import type { PrArgumentHandling } from './pr.ts';
import { reportPrStop, stopOnGhFailure } from './stop.ts';

type ParsedCondition = { condition: WaitCondition } | { problem: string };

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

const instantExample = '2026-12-09T21:00:00Z';

const waitOptionNames = {
  values: ['--until', '--timeout', '--deadline'],
  flags: [],
  missingValue: {
    '--until': '--until needs a condition: ready, green or any-change',
    '--timeout': '--timeout needs a number of minutes',
    '--deadline': `--deadline needs an instant, such as ${instantExample}`,
  },
} as const;

const parseCondition = (until: string | undefined): ParsedCondition => {
  if (until === undefined) {
    return { condition: 'ready' };
  }

  const condition = waitConditions.get(until);

  if (condition === undefined) {
    return { problem: `'${until}' is not a condition; use ready, green or any-change` };
  }

  return { condition };
};

const wholeNumberPattern = /^-?\d+$/u;

const parseTimeout = (timeout: string): ParsedLimit => {
  if (!wholeNumberPattern.test(timeout)) {
    return { problem: `'${timeout}' is not a whole number of minutes` };
  }

  const minutes = Number(timeout);

  if (minutes < 1) {
    return { problem: `'${timeout}' is below the smallest timeout, 1 minute` };
  }

  if (!Number.isSafeInteger(minutes)) {
    const largest = String(Number.MAX_SAFE_INTEGER);

    return { problem: `'${timeout}' is above the largest timeout, ${largest} minutes` };
  }

  return { limit: { kind: 'timeout', minutes } };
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

const parseDeadline = (deadline: string): ParsedLimit => {
  const instant = parseInstant(deadline);

  if (instant === undefined) {
    return {
      problem:
        `'${deadline}' is not an instant; give a date, a time in seconds and an offset, ` +
        `such as ${instantExample}`,
    };
  }

  return { limit: { kind: 'deadline', instant } };
};

const parseLimit = (timeout: string | undefined, deadline: string | undefined): ParsedLimit => {
  if (timeout !== undefined && deadline !== undefined) {
    return { problem: 'give --timeout or --deadline, not both' };
  }

  if (timeout !== undefined) {
    return parseTimeout(timeout);
  }

  if (deadline !== undefined) {
    return parseDeadline(deadline);
  }

  return { limit: { kind: 'none' } };
};

const parseWaitArguments = (
  waitArguments: string[],
  parsePullRequestNumber: PrArgumentHandling['parsePullRequestNumber'],
): WaitRequest | { problem: string } => {
  const parsed = parseOptions(waitArguments, waitOptionNames, 'pr wait');

  if ('problem' in parsed) {
    return parsed;
  }

  const parsedCondition = parseCondition(parsed.values.get('--until'));

  if ('problem' in parsedCondition) {
    return parsedCondition;
  }

  const parsedLimit = parseLimit(parsed.values.get('--timeout'), parsed.values.get('--deadline'));

  if ('problem' in parsedLimit) {
    return parsedLimit;
  }

  const [number, extraArgument] = parsed.positionals;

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

const stopWait = (error: unknown) => reportPrStop('wait', error);

const runPrWait: (
  request: WaitRequest,
) => Effect.Effect<
  number,
  never,
  Gh | Git | FileSystem.FileSystem | Lock | SecureRandom.SecureRandom
> = Effect.fn('runPrWait')(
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
  Effect.catchCauseFilter(findLastDefect, (defect) => reportPrStop('wait', defect)),
  stopOnGhFailure('wait'),
);

export const runPrWaitCommand = (
  waitArguments: string[],
  { parsePullRequestNumber, reportArgumentProblem }: PrArgumentHandling,
): Effect.Effect<
  number,
  never,
  Gh | Git | FileSystem.FileSystem | Lock | SecureRandom.SecureRandom
> => {
  const request = parseWaitArguments(waitArguments, parsePullRequestNumber);

  return 'problem' in request ? reportArgumentProblem(request.problem) : runPrWait(request);
};
