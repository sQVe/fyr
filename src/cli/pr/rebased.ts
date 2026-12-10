import { Console, Effect } from 'effect';

import type { Git } from '../../core/git.ts';
import {
  compareRebase,
  describeRebase,
  resolveRebaseCommits,
} from '../../core/pr/restack/compare.ts';
import { printLines } from '../output.ts';
import type { PrArgumentHandling } from './pr.ts';
import { catchPrStops } from './stop.ts';

const rebasedCommitCount = 4;

const runPrRebased: (rebasedArguments: string[]) => Effect.Effect<number, never, Git> = Effect.fn(
  'runPrRebased',
)(function* (rebasedArguments: string[]) {
  const resolved = yield* resolveRebaseCommits(rebasedArguments);

  if ('problem' in resolved) {
    yield* Console.error(`fyr: pr rebased: ${resolved.problem}`);

    return 2;
  }

  const [oldBase = '', oldHead = '', newBase = '', newHead = ''] = resolved.commits;
  const comparison = yield* compareRebase({ oldBase, oldHead, newBase, newHead });

  yield* printLines(describeRebase(comparison));

  return comparison.isBaseOnly ? 0 : 1;
}, catchPrStops('rebased'));

export const runPrRebasedCommand = (
  rebasedArguments: string[],
  reportArgumentProblem: PrArgumentHandling['reportArgumentProblem'],
): Effect.Effect<number, never, Git> => {
  if (rebasedArguments.length !== rebasedCommitCount) {
    return reportArgumentProblem('pr rebased needs four commits');
  }

  return runPrRebased(rebasedArguments);
};
