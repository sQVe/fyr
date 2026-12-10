import { Console, Effect } from 'effect';

import { mergePullRequest } from '../../core/pr/merge/merge.ts';
import type { MergeRequest, MergeResult, MergeServices } from '../../core/pr/merge/merge.ts';
import { onOneLine } from '../../core/pr/status.ts';
import { parseOptions } from '../options.ts';
import { catchStops } from '../output.ts';
import type { PrArgumentHandling } from './pr.ts';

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

export const parseMergeArguments = (
  mergeArguments: string[],
  parsePullRequestNumber: PrArgumentHandling['parsePullRequestNumber'],
): MergeRequest | { problem: string } => {
  const names = { values: ['--token'], flags: [] };
  const parsed = parseOptions(mergeArguments, names, 'pr merge');

  if ('problem' in parsed) {
    return parsed;
  }

  const [number, extraArgument] = parsed.positionals;

  if (number === undefined) {
    return { problem: 'pr merge needs a pull request number' };
  }

  if (extraArgument !== undefined) {
    return { problem: `unexpected argument '${extraArgument}' for pr merge` };
  }

  const token = parsed.values.get('--token');

  if (token === undefined) {
    return { problem: 'pr merge needs --token <token>' };
  }

  if (token === '') {
    return { problem: '--token needs a value' };
  }

  const parsedNumber = parsePullRequestNumber(number);

  return 'problem' in parsedNumber ? parsedNumber : { number: parsedNumber.number, token };
};

export const runPrMergeCommand = (
  mergeArguments: string[],
  { parsePullRequestNumber, reportArgumentProblem }: PrArgumentHandling,
): Effect.Effect<number, never, MergeServices> => {
  const request = parseMergeArguments(mergeArguments, parsePullRequestNumber);

  return 'problem' in request ? reportArgumentProblem(request.problem) : runPrMerge(request);
};
