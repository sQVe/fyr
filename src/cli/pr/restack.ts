import { Console, Effect } from 'effect';
import type { FileSystem } from 'effect';

import type { Git } from '../../core/git.ts';
import { readOpenPullRequests, readPullRequestSummary } from '../../core/pr/gh/gh.ts';
import type { Gh } from '../../core/pr/gh/gh.ts';
import { describeLayer, restackChain } from '../../core/pr/restack/restack.ts';
import type { LayerReport } from '../../core/pr/restack/restack.ts';
import { findLayers } from '../../core/pr/stack/chain.ts';
import type { Command } from '../options.ts';
import { findPullRequestNumberProblem } from './number.ts';
import type { CliEffects } from './pr.ts';
import { isRepositoryOverridden } from './repositoryOverride.ts';
import { catchPrStops } from './stop.ts';

interface RestackRequest {
  number: number;
  until: number | undefined;
  isContinue: boolean;
}

const reportProblem = (problem: string): Effect.Effect<number> =>
  Console.error(`fyr: pr restack: ${problem}`).pipe(Effect.as(2));

const printLayer = (report: LayerReport) => Console.log(describeLayer(report));

const runPrRestack: (
  request: RestackRequest,
) => Effect.Effect<number, never, Gh | Git | FileSystem.FileSystem> = Effect.fn('runPrRestack')(
  function* ({ number, until, isContinue }: RestackRequest) {
    const bottom = yield* readPullRequestSummary(number);
    const openPullRequests = yield* readOpenPullRequests;
    const chain = findLayers(bottom, openPullRequests, until);

    if ('problem' in chain) {
      return yield* reportProblem(chain.problem);
    }

    const { layers, forkTop } = chain;
    const restackPlan = { bottomHead: bottom.headRefName, layers, forkTop };
    const outcome = yield* restackChain(restackPlan, isContinue, printLayer);

    if (outcome === 'no-rebase') {
      return yield* reportProblem(`no layer above #${String(number)} has a rebase in progress`);
    }

    return outcome === 'stopped' ? 1 : 0;
  },
  catchPrStops('restack'),
);

export const prRestackCommand: Command<
  Pick<CliEffects, 'ghRepository'>,
  Gh | Git | FileSystem.FileSystem
> = {
  spec: {
    name: 'pr restack',
    positionals: [
      {
        name: '<pr>',
        missing: 'pr restack needs a pull request number',
        check: findPullRequestNumberProblem,
      },
    ],
    options: [
      {
        name: '--until',
        value: '<layer>',
        missingValue: 'pr restack --until needs a pull request number',
        check: findPullRequestNumberProblem,
      },
      { name: '--continue' },
    ],
    notes: ['exits 1 when a layer is held or in conflict, and 2 when it cannot run'],
  },
  run: ({ positionals: [number], values, flags }, { ghRepository }) => {
    if (isRepositoryOverridden(ghRepository)) {
      return Console.error(
        'fyr: pr restack reads the local repository, so it cannot run when GH_REPO is set',
      ).pipe(Effect.as(2));
    }

    const untilText = values.get('--until');
    const until = untilText === undefined ? undefined : Number(untilText);

    return runPrRestack({ number: Number(number), until, isContinue: flags.has('--continue') });
  },
};
