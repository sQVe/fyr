import { Console, Effect } from 'effect';

import { mergePullRequest } from '../../core/pr/merge/merge.ts';
import type { MergeRequest, MergeResult, MergeServices } from '../../core/pr/merge/merge.ts';
import { onOneLine } from '../../core/pr/status.ts';
import { readRequired } from '../options.ts';
import type { Command, ParsedCommand } from '../options.ts';
import { catchStops } from '../output.ts';
import { findPullRequestNumberProblem } from './number.ts';

const unknownOutcomeExitCode = 5;

const printResult = Effect.fn('printResult')(function* (
  result: MergeResult,
): Effect.fn.Return<number> {
  if (result.outcome === 'merged') {
    yield* Console.log(`Merge: ${result.commit}`);

    return 0;
  }

  if (result.outcome === 'refused') {
    yield* Console.log(`Refused: ${onOneLine(result.message)}`);
    yield* Console.log(`Result: ${result.tag}`);

    return 1;
  }

  if (result.outcome === 'unknown') {
    const message = onOneLine(result.message);

    yield* Console.log(`Unknown: the outcome of the merge is unknown: ${message}`);
    yield* Console.log('Result: unknown');

    return unknownOutcomeExitCode;
  }

  yield* Console.log(`Result: ${result.outcome}`);

  return 1;
});

export const reportResult = (result: MergeResult): Effect.Effect<number> => {
  const printed = printResult(result);

  if (result.outcome === 'refused') {
    return printed;
  }

  // The merge call was sent, so a failed print must not read as a stop before it.
  return printed.pipe(Effect.catchDefect(() => Effect.succeed(unknownOutcomeExitCode)));
};

const runPrMerge = (request: MergeRequest): Effect.Effect<number, never, MergeServices> =>
  mergePullRequest(request).pipe(Effect.flatMap(reportResult), catchStops('pr merge'));

export const toMergeRequest = ({ positionals: [number], values }: ParsedCommand): MergeRequest => ({
  number: Number(number),
  token: readRequired(values.get('--token'), '--token'),
});

export const prMergeCommand: Command<unknown, MergeServices> = {
  spec: {
    name: 'pr merge',
    positionals: [
      {
        name: '<pr>',
        missing: 'pr merge needs a pull request number',
        check: findPullRequestNumberProblem,
      },
    ],
    options: [
      {
        name: '--token',
        value: '<token>',
        missing: 'pr merge needs --token <token>',
        check: (token) => (token === '' ? '--token needs a value' : undefined),
      },
    ],
    notes: ['exits 1 when it merges nothing, and 5 when the outcome is unknown'],
  },
  run: (parsed) => runPrMerge(toMergeRequest(parsed)),
};
