import { Console, Effect } from 'effect';

import type { Git } from '../../core/git.ts';
import {
  compareRebase,
  describeRebase,
  resolveRebaseCommits,
} from '../../core/pr/restack/compare.ts';
import type { Command } from '../options.ts';
import { printLines } from '../output.ts';
import { catchPrStops } from './stop.ts';

const needsFourCommits = 'pr rebased needs four commits';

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

const commitNames = ['<old-base>', '<old-head>', '<new-base>', '<new-head>'];

export const prRebasedCommand: Command<unknown, Git> = {
  spec: {
    name: 'pr rebased',
    positionals: commitNames.map((name) => ({ name, missing: needsFourCommits })),
  },
  run: ({ positionals }) => runPrRebased(positionals),
};
