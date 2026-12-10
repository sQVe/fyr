import { Console, Effect } from 'effect';
import type { FileSystem } from 'effect';

import type { Git } from '../../core/git.ts';
import { readOpenPullRequests, readPullRequestSummary } from '../../core/pr/gh/gh.ts';
import type { Gh } from '../../core/pr/gh/gh.ts';
import { describeLayer, restackChain } from '../../core/pr/restack/restack.ts';
import type { LayerReport } from '../../core/pr/restack/restack.ts';
import { findLayers } from '../../core/pr/stack/chain.ts';
import type { PrArgumentHandling } from './pr.ts';
import { isRepositoryOverridden } from './repositoryOverride.ts';
import { catchPrStops } from './stop.ts';

interface RestackRequest {
  number: number;
  until: number | undefined;
  isContinue: boolean;
}

type ParsedUntil = { until: number | undefined; otherWords: string[] } | { problem: string };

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

const parseUntil = (
  restackArguments: string[],
  parsePullRequestNumber: PrArgumentHandling['parsePullRequestNumber'],
): ParsedUntil => {
  const index = restackArguments.indexOf('--until');

  if (index === -1) {
    return { until: undefined, otherWords: restackArguments };
  }

  const text = restackArguments[index + 1];

  if (text === undefined || text.startsWith('--')) {
    return { problem: 'pr restack --until needs a pull request number' };
  }

  const otherWords = restackArguments.toSpliced(index, 2);

  if (otherWords.includes('--until')) {
    return { problem: 'pr restack takes --until once' };
  }

  const parsed = parsePullRequestNumber(text);

  if ('problem' in parsed) {
    return parsed;
  }

  return { until: parsed.number, otherWords };
};

const parseRequest = (
  restackArguments: string[],
  parsePullRequestNumber: PrArgumentHandling['parsePullRequestNumber'],
): ParsedRequest => {
  const parsedUntil = parseUntil(restackArguments, parsePullRequestNumber);

  if ('problem' in parsedUntil) {
    return parsedUntil;
  }

  const { until, otherWords } = parsedUntil;
  const words = otherWords.filter((word) => word !== '--continue');
  const continueCount = otherWords.length - words.length;
  const [text, extraWord] = words;

  if (continueCount > 1) {
    return { problem: 'pr restack takes --continue once' };
  }

  if (text === undefined) {
    return { problem: 'pr restack needs a pull request number' };
  }

  if (extraWord !== undefined) {
    return { problem: `unexpected argument '${extraWord}' for pr restack` };
  }

  const parsed = parsePullRequestNumber(text);

  if ('problem' in parsed) {
    return parsed;
  }

  return { request: { number: parsed.number, until, isContinue: continueCount === 1 } };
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
