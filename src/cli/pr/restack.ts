import { Console, Effect } from 'effect';
import type { FileSystem } from 'effect';

import type { Git } from '../../core/git.ts';
import { readOpenPullRequests, readPullRequestSummary } from '../../core/pr/gh/gh.ts';
import type { Gh } from '../../core/pr/gh/gh.ts';
import { describeLayer, restackChain } from '../../core/pr/restack/restack.ts';
import type { LayerReport } from '../../core/pr/restack/restack.ts';
import { findLayers } from '../../core/pr/stack/chain.ts';
import { parseOptions } from '../options.ts';
import type { PrArgumentHandling } from './pr.ts';
import { isRepositoryOverridden } from './repositoryOverride.ts';
import { catchPrStops } from './stop.ts';

interface RestackRequest {
  number: number;
  until: number | undefined;
  isContinue: boolean;
}

type ParsedRequest = { request: RestackRequest } | { problem: string };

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

const restackOptionNames = {
  values: ['--until'],
  flags: ['--continue'],
  missingValue: { '--until': 'pr restack --until needs a pull request number' },
} as const;

const parseRequest = (
  restackArguments: string[],
  parsePullRequestNumber: PrArgumentHandling['parsePullRequestNumber'],
): ParsedRequest => {
  const parsed = parseOptions(restackArguments, restackOptionNames, 'pr restack');

  if ('problem' in parsed) {
    return parsed;
  }

  const [text, extraWord] = parsed.positionals;

  if (text === undefined) {
    return { problem: 'pr restack needs a pull request number' };
  }

  if (extraWord !== undefined) {
    return { problem: `unexpected argument '${extraWord}' for pr restack` };
  }

  const parsedNumber = parsePullRequestNumber(text);

  if ('problem' in parsedNumber) {
    return parsedNumber;
  }

  const untilText = parsed.values.get('--until');
  const parsedUntil = untilText === undefined ? undefined : parsePullRequestNumber(untilText);

  if (parsedUntil !== undefined && 'problem' in parsedUntil) {
    return parsedUntil;
  }

  const isContinue = parsed.flags.has('--continue');

  return { request: { number: parsedNumber.number, until: parsedUntil?.number, isContinue } };
};

export const runPrRestackCommand = (
  restackArguments: string[],
  ghRepository: string | undefined,
  { parsePullRequestNumber, reportArgumentProblem }: PrArgumentHandling,
): Effect.Effect<number, never, Gh | Git | FileSystem.FileSystem> => {
  const parsed = parseRequest(restackArguments, parsePullRequestNumber);

  if ('problem' in parsed) {
    return reportArgumentProblem(parsed.problem);
  }

  if (isRepositoryOverridden(ghRepository)) {
    return Console.error(
      'fyr: pr restack reads the local repository, so it cannot run when GH_REPO is set',
    ).pipe(Effect.as(2));
  }

  return runPrRestack(parsed.request);
};
