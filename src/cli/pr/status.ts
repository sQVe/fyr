import { Console, Effect } from 'effect';

import { findBranchPullRequest, readPullRequest } from '../../core/pr/gh/gh.ts';
import type { Gh } from '../../core/pr/gh/gh.ts';
import { describeStatus } from '../../core/pr/status.ts';
import type { PrArgumentHandling } from './pr.ts';
import { reportStop, stopOnGhFailure } from './stop.ts';

const runPrStatus: (givenNumber: number | undefined) => Effect.Effect<number, never, Gh> =
  Effect.fn('runPrStatus')(
    function* (givenNumber: number | undefined) {
      const number = givenNumber ?? (yield* findBranchPullRequest);
      const facts = yield* readPullRequest(number);
      const report = describeStatus(facts);

      yield* Console.log(report.text);

      return report.isReady ? 0 : 1;
    },
    Effect.catchTag('BranchPullRequestError', (error) => reportStop('status', error.message)),
    stopOnGhFailure('status'),
  );

export const runPrStatusCommand = (
  statusArguments: string[],
  { parsePullRequestNumber, reportArgumentProblem }: PrArgumentHandling,
): Effect.Effect<number, never, Gh> => {
  const [number, extraArgument] = statusArguments;

  if (extraArgument !== undefined) {
    return reportArgumentProblem(`unexpected argument '${extraArgument}' for pr status`);
  }

  if (number === undefined) {
    return runPrStatus(undefined);
  }

  const parsed = parsePullRequestNumber(number);

  if ('problem' in parsed) {
    return reportArgumentProblem(parsed.problem);
  }

  return runPrStatus(parsed.number);
};
