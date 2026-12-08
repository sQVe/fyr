import { Console, Effect } from 'effect';
import type { FileSystem } from 'effect';
import type { PlatformError } from 'effect/PlatformError';

import { readFeedback } from '../../../core/pr/feedback/feedback.ts';
import type { Gh } from '../../../core/pr/gh/gh.ts';
import { describeError } from '../../output.ts';
import type { CliOutput } from '../../output.ts';
import type { CliEffects, ParsedNumber, PrArgumentHandling } from '../pr.ts';
import { runPrFeedbackPublishCommand } from './publish.ts';

const reportStop = (message: string) =>
  Console.error(`fyr: pr feedback stopped: ${message}`).pipe(Effect.as(2));

// The platform's message names only the operation and the path. The message of the system's error
// also says what went wrong, such as `ENOSPC: no space left on device`.
const describePlatformError = (error: PlatformError): string =>
  error.cause instanceof Error ? error.cause.message : error.message;

const runPrFeedback: (
  number: number,
  temporaryFolder: string,
) => Effect.Effect<number, never, Gh | FileSystem.FileSystem> = Effect.fn('runPrFeedback')(
  function* (number: number, temporaryFolder: string) {
    const document = yield* readFeedback(number, temporaryFolder);

    yield* Console.log(JSON.stringify(document, null, 2));

    return 0;
  },
  Effect.catchTags({
    GhCommandError: (error) => reportStop(error.message),
    GhResponseError: (error) => reportStop(error.message),
    PlatformError: (error) => reportStop(describePlatformError(error)),
  }),
  Effect.catchDefect((defect) => reportStop(describeError(defect))),
);

// The document is the only output for now, so `--json` is required and a later output can become
// the default.
const parseFeedbackArguments = (
  feedbackArguments: string[],
  parsePullRequestNumber: PrArgumentHandling['parsePullRequestNumber'],
): ParsedNumber => {
  const others = feedbackArguments.filter((argument) => argument !== '--json');
  const [number, extraArgument] = others;
  const unknownOption = others.find((argument) => argument.startsWith('-'));

  if (unknownOption !== undefined) {
    return { problem: `unknown option '${unknownOption}' for pr feedback` };
  }

  if (number === undefined) {
    return { problem: 'pr feedback needs a pull request number' };
  }

  if (extraArgument !== undefined) {
    return { problem: `unexpected argument '${extraArgument}' for pr feedback` };
  }

  if (!feedbackArguments.includes('--json')) {
    return { problem: 'pr feedback needs --json' };
  }

  return parsePullRequestNumber(number);
};

export const runPrFeedbackCommand = (
  feedbackArguments: string[],
  output: CliOutput,
  effects: CliEffects,
  argumentHandling: PrArgumentHandling,
): Effect.Effect<number, never, Gh | FileSystem.FileSystem> => {
  const { parsePullRequestNumber, rejectArguments, reportArgumentProblem } = argumentHandling;
  const [command, ...publishArguments] = feedbackArguments;

  if (command === 'publish') {
    return Effect.sync(() =>
      runPrFeedbackPublishCommand(publishArguments, output, effects, rejectArguments),
    );
  }

  const parsed = parseFeedbackArguments(feedbackArguments, parsePullRequestNumber);

  if ('problem' in parsed) {
    return reportArgumentProblem(parsed.problem);
  }

  return runPrFeedback(parsed.number, effects.temporaryFolder);
};
