import { Console, Effect } from 'effect';

import { findBranchPullRequest, readPullRequest } from '../../core/pr/gh/gh.ts';
import type { Gh } from '../../core/pr/gh/gh.ts';
import { describeStatus } from '../../core/pr/status.ts';
import { describeError } from '../output.ts';
import type { PrArgumentHandling } from './pr.ts';

const reportStop = (error: { message: string }) =>
  Console.error(`fyr: pr status stopped: ${error.message}`).pipe(Effect.as(2));

const runPrStatus: (givenNumber: number | undefined) => Effect.Effect<number, never, Gh> =
  Effect.fn('runPrStatus')(
    function* (givenNumber: number | undefined) {
      const number = givenNumber ?? (yield* findBranchPullRequest());
      const facts = yield* readPullRequest(number);
      const report = describeStatus(facts);

      // The report ends with a line feed, and `Console.log` adds its own.
      const lines = report.text.slice(0, -1);

      yield* Console.log(lines);

      return report.isReady ? 0 : 1;
    },
    Effect.catchTags({
      BranchPullRequestError: reportStop,
      GhCommandError: reportStop,
      GhResponseError: reportStop,
    }),
    Effect.catchDefect((defect) => reportStop({ message: describeError(defect) })),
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
