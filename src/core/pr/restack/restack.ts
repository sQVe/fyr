import { Effect, Result } from 'effect';

import { catchStatusOne, Git, ignoreReplacements, isAncestor, resolveCommit } from '../../git.ts';
import type { GitCommandError } from '../../git.ts';
import { compareRebase } from './compare.ts';
import {
  findReadyWorktree,
  findWorktree,
  hasOtherStepsThanPicks,
  hasQueuedRefUpdates,
} from './worktree.ts';
import type { RestackError, RestackServices } from './worktree.ts';

interface Layer {
  number: number;
  headRefName: string;
  headRefOid: string;
}

// The layers of this repository above the bottom, and a pull request of another repository on top.
export interface RestackChain {
  bottomHead: string;
  layers: Layer[];
  forkTop: { number: number } | undefined;
}

export type LayerReport =
  | { kind: 'current'; number: number }
  | { kind: 'base-only' | 'changed'; number: number; oldHead: string; newHead: string }
  | { kind: 'conflict'; number: number; files: string[] }
  | { kind: 'held'; number: number; reason: string };

type HeldReport = Extract<LayerReport, { kind: 'held' }>;

// `stopped` ends at a held layer or a conflict, and `no-rebase` is a continue with nothing to
// continue.
type RestackOutcome = 'done' | 'stopped' | 'no-rebase';

// The commits of a layer and its parent, read before the rebase moves the branch.
interface LayerPins {
  parent: string;
  newBase: string;
  oldHead: string;
}

// The layer that `--continue` rebased, with the head it had before its rebase.
interface ContinuedLayer {
  number: number;
  oldHead: string;
  conflicts: string[];
}

// `show-ref` names the ref in its message when the branch is missing.
const readBranchHead = Effect.fn('readBranchHead')(function* (
  branch: string,
): Effect.fn.Return<string, GitCommandError, Git> {
  const git = yield* Git;
  const output = yield* git.run(['show-ref', '--verify', '--hash', `refs/heads/${branch}`]);

  return output.trim();
});

const readForkPoint = Effect.fn('readForkPoint')(function* (
  parent: string,
  branch: string,
): Effect.fn.Return<string, GitCommandError, Git> {
  const git = yield* Git;
  const refs = [`refs/heads/${parent}`, `refs/heads/${branch}`];
  const forkPoint = yield* catchStatusOne(git.run(['merge-base', '--fork-point', ...refs]));
  const found = forkPoint?.trim() ?? '';

  if (found !== '') {
    return found;
  }

  const mergeBase = yield* git.run(['merge-base', ...refs]);

  return mergeBase.trim();
});

// `rebase.updateRefs` would move branches that are no layer. `rebase.rebaseMerges` would write steps
// that `--continue` holds. `rerere` must not stage a resolution, or a conflict would show no file.
const rebaseConfig = [
  '-c',
  'rebase.updateRefs=false',
  '-c',
  'rebase.rebaseMerges=false',
  '-c',
  'rerere.autoUpdate=false',
];

// Returns the files in conflict where the rebase stopped on them, and none when it ran to its end.
const attemptRebase = Effect.fn('attemptRebase')(function* (
  folder: string,
  rebaseArguments: string[],
): Effect.fn.Return<string[], GitCommandError, Git> {
  const git = yield* Git;

  const rebase = git.run(['-C', folder, ...rebaseConfig, 'rebase', ...rebaseArguments], {
    GIT_EDITOR: 'true',
  });

  const outcome = yield* Effect.result(rebase);

  if (Result.isSuccess(outcome)) {
    return [];
  }

  const unmerged = yield* git.run(['-C', folder, 'diff', '--name-only', '--diff-filter=U']);
  const files = unmerged.split('\n').filter((file) => file !== '');

  if (files.length === 0) {
    return yield* outcome.failure;
  }

  return files;
});

// A pull request head that the branch does not hold means that the remote moved on its own.
const findStaleHeadReason = Effect.fn('findStaleHeadReason')(function* (
  { headRefName, headRefOid }: Layer,
  head: string,
): Effect.fn.Return<string | undefined, GitCommandError, Git> {
  const known = yield* resolveCommit(headRefOid);
  const isHeld = known !== undefined && (yield* isAncestor(known, head));

  if (isHeld) {
    return undefined;
  }

  return `the branch ${headRefName} does not hold the pull request head ${headRefOid}`;
});

// The branch keeps its old head until the rebase ends.
const continueLayer = Effect.fn('continueLayer')(function* (
  folder: string,
  layer: Layer,
): Effect.fn.Return<ContinuedLayer | HeldReport, RestackError, RestackServices> {
  const { number, headRefName } = layer;

  if (yield* hasQueuedRefUpdates(folder)) {
    return { kind: 'held', number, reason: 'its rebase also moves other branches' };
  }

  if (yield* hasOtherStepsThanPicks(folder)) {
    return { kind: 'held', number, reason: 'its rebase runs other steps than picks' };
  }

  const oldHead = yield* readBranchHead(headRefName);
  const reason = yield* findStaleHeadReason(layer, oldHead);

  if (reason !== undefined) {
    return { kind: 'held', number, reason };
  }

  const conflicts = yield* attemptRebase(folder, ['--continue']);

  return { number, oldHead, conflicts };
});

const continueRebase = Effect.fn('continueRebase')(function* (
  layers: Layer[],
): Effect.fn.Return<ContinuedLayer | HeldReport | undefined, RestackError, RestackServices> {
  for (const layer of layers) {
    const worktree = yield* findWorktree(layer.headRefName);

    if (worktree?.rebasingRef === `refs/heads/${layer.headRefName}`) {
      return yield* continueLayer(worktree.folder, layer);
    }
  }

  return undefined;
});

const rebaseLayer = Effect.fn('rebaseLayer')(function* (
  folder: string,
  layer: Layer,
  pins: LayerPins,
): Effect.fn.Return<LayerReport, RestackError, RestackServices> {
  const { number, headRefName } = layer;
  const { parent, newBase, oldHead } = pins;
  const oldBase = yield* readForkPoint(parent, headRefName);
  // Naming the branch keeps the rebase on it, also when the worktree changed checkout since the
  // lookup.
  // The command never aborts after a failed rebase, because the rebase in progress there can be one
  // that another process started.
  const files = yield* attemptRebase(folder, ['--onto', newBase, oldBase, headRefName]);

  if (files.length > 0) {
    return { kind: 'conflict', number, files };
  }

  const newHead = yield* readBranchHead(headRefName);
  const comparison = yield* compareRebase({ oldBase, oldHead, newBase, newHead });
  const kind = comparison.isBaseOnly ? 'base-only' : 'changed';

  return { kind, number, oldHead, newHead };
});

const restackLayer = Effect.fn('restackLayer')(function* (
  layer: Layer,
  parent: string,
  continued: ContinuedLayer | undefined,
): Effect.fn.Return<LayerReport, RestackError, RestackServices> {
  const { number, headRefName } = layer;
  const worktree = yield* findReadyWorktree(headRefName);

  if ('reason' in worktree) {
    return { kind: 'held', number, reason: worktree.reason };
  }

  const newBase = yield* readBranchHead(parent);
  const head = yield* readBranchHead(headRefName);
  const isCurrent = yield* isAncestor(newBase, head);
  const isContinued = continued?.number === number;

  // A layer that an earlier run rebased no longer holds the pull request head until it is pushed,
  // so only a layer that this run is about to rebase for the first time needs it.
  const needsPullRequestHead = !isCurrent && !isContinued;

  const staleReason = needsPullRequestHead ? yield* findStaleHeadReason(layer, head) : undefined;

  if (staleReason !== undefined) {
    return { kind: 'held', number, reason: staleReason };
  }

  const report: LayerReport = isCurrent
    ? { kind: 'current', number }
    : yield* rebaseLayer(worktree.folder, layer, { parent, newBase, oldHead: head });

  if (!isContinued || report.kind === 'conflict') {
    return report;
  }

  // A resolved conflict is never base-only, and its old head is the one before the first rebase.
  const newHead = yield* readBranchHead(headRefName);

  return { kind: 'changed', number, oldHead: continued.oldHead, newHead };
});

const restackLayers = Effect.fn('restackLayers')(function* (
  { bottomHead, layers, forkTop }: RestackChain,
  continued: ContinuedLayer | undefined,
  onReport: (report: LayerReport) => Effect.Effect<void>,
): Effect.fn.Return<RestackOutcome, RestackError, RestackServices> {
  let parent = bottomHead;

  for (const layer of layers) {
    const report = yield* restackLayer(layer, parent, continued);

    yield* onReport(report);

    const isStopped = report.kind === 'held' || report.kind === 'conflict';

    if (isStopped) {
      return 'stopped';
    }

    parent = layer.headRefName;
  }

  if (forkTop !== undefined) {
    yield* onReport({
      kind: 'held',
      number: forkTop.number,
      reason: 'it comes from another repository',
    });

    return 'stopped';
  }

  return 'done';
});

const runRestack = Effect.fn('runRestack')(function* (
  chain: RestackChain,
  isContinue: boolean,
  onReport: (report: LayerReport) => Effect.Effect<void>,
): Effect.fn.Return<RestackOutcome, RestackError, RestackServices> {
  if (!isContinue) {
    return yield* restackLayers(chain, undefined, onReport);
  }

  const continued = yield* continueRebase(chain.layers);

  if (continued === undefined) {
    return 'no-rebase';
  }

  if ('kind' in continued) {
    yield* onReport(continued);

    return 'stopped';
  }

  const { number, conflicts } = continued;

  if (conflicts.length > 0) {
    yield* onReport({ kind: 'conflict', number, files: conflicts });

    return 'stopped';
  }

  return yield* restackLayers(chain, continued, onReport);
});

// A partial clone fetches a missing object by itself unless git is told not to.
const refuseLazyFetch = Effect.updateService(Git, (git) => ({
  run: (gitArguments, environment) =>
    git.run(gitArguments, { ...environment, GIT_NO_LAZY_FETCH: '1' }),
}));

// `--continue` continues the lowest layer with a rebase in progress, then restacks from the start.
// A publish sends the objects themselves, so no git call reads replacements or grafts.
export const restackChain = (
  chain: RestackChain,
  isContinue: boolean,
  onReport: (report: LayerReport) => Effect.Effect<void>,
): Effect.Effect<RestackOutcome, RestackError, RestackServices> =>
  runRestack(chain, isContinue, onReport).pipe(ignoreReplacements, refuseLazyFetch);

export const describeLayer = (report: LayerReport): string => {
  const line = `Layer: ${report.kind} ${String(report.number)}`;

  if (report.kind === 'current') {
    return line;
  }

  if (report.kind === 'conflict') {
    return `${line} ${report.files.join(', ')}`;
  }

  if (report.kind === 'held') {
    return `${line} ${report.reason}`;
  }

  return `${line} old=${report.oldHead} new=${report.newHead}`;
};
