import type { PullRequestSummary } from '../gh/gh.ts';
import { isLayer, listNumbers } from './stack.ts';

interface OpenPullRequests {
  defaultBranch: string;
  openPullRequests: PullRequestSummary[];
}

// A pull request of another repository by the same author ends the chain, so that a restack holds
// it. Its branch name can match a local branch that is no layer, so it is kept apart.
export type LayerChain =
  | { layers: PullRequestSummary[]; forkTop: PullRequestSummary | undefined }
  | { problem: string };

const isChainCandidate = (
  candidate: PullRequestSummary,
  below: PullRequestSummary,
  defaultBranch: string,
) => {
  const isOwnLayer = isLayer(candidate, below.author, defaultBranch);
  const isFork = candidate.isCrossRepository && candidate.author === below.author;
  const isByAuthor = isOwnLayer || isFork;

  return candidate.baseRefName === below.headRefName && isByAuthor;
};

const findChildren = (below: PullRequestSummary, open: OpenPullRequests) =>
  open.openPullRequests.filter((candidate) =>
    isChainCandidate(candidate, below, open.defaultBranch),
  );

const findSameHead = (layer: PullRequestSummary, openPullRequests: PullRequestSummary[]) =>
  openPullRequests.filter(
    (candidate) => !candidate.isCrossRepository && candidate.headRefName === layer.headRefName,
  );

const describeCycle = (bottom: PullRequestSummary): LayerChain => ({
  problem: `the pull requests above #${String(bottom.number)} form a cycle`,
});

const endChain = (
  bottom: PullRequestSummary,
  layers: PullRequestSummary[],
  forkTop: PullRequestSummary | undefined,
  until: number | undefined,
): LayerChain => {
  const isUntilMissed = until !== undefined && forkTop?.number !== until;

  if (isUntilMissed) {
    return { problem: `#${String(until)} is no layer above #${String(bottom.number)}` };
  }

  return { layers, forkTop };
};

// The open pull requests above `bottom`, the lowest first. Each one is on top of the one before.
// `until` names the layer that ends the walk, so that nothing above it is read but the edge back to
// the bottom.
export const findLayers = (
  bottom: PullRequestSummary,
  open: OpenPullRequests,
  until?: number,
): LayerChain => {
  const { defaultBranch, openPullRequests } = open;

  if (bottom.state !== 'open') {
    return { problem: `#${String(bottom.number)} is ${bottom.state}, not open` };
  }

  const layers: PullRequestSummary[] = [];
  const visited = new Set([bottom.number]);
  let below = bottom;

  while (isLayer(below, below.author, defaultBranch)) {
    const children = findChildren(below, open);

    const [next] = children;

    if (next === undefined) {
      break;
    }

    if (children.length > 1) {
      const branch = below.headRefName;

      return {
        problem: `the pull requests ${listNumbers(children)} are both on top of the branch ${branch}`,
      };
    }

    if (next.isCrossRepository) {
      return endChain(bottom, layers, next, until);
    }

    if (visited.has(next.number)) {
      return describeCycle(bottom);
    }

    const sameHead = findSameHead(next, openPullRequests);

    if (sameHead.length > 1) {
      const branch = next.headRefName;

      return {
        problem: `the pull requests ${listNumbers(sameHead)} have the same head branch ${branch}`,
      };
    }

    layers.push(next);
    visited.add(next.number);

    if (next.number === until) {
      const isCycle = findChildren(next, open).some((child) => child.number === bottom.number);

      return isCycle ? describeCycle(bottom) : { layers, forkTop: undefined };
    }

    below = next;
  }

  return endChain(bottom, layers, undefined, until);
};
