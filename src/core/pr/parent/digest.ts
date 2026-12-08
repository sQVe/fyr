import { createHash } from 'node:crypto';

import type { BranchPullRequest } from './reads.ts';

interface ApprovedState {
  remote: string | undefined;
  pushUrls: string[];
  pullRequest: BranchPullRequest | undefined;
  parent: BranchPullRequest | undefined;
}

// Covers what an approved push and link depend on but the skill does not write: the remote and its
// push URLs, the parent with its base and stack, and the stack of this branch's pull request. A pull
// request that the skill created since keeps the digest, because it is in no stack.
export const digestApprovedState = ({
  remote,
  pushUrls,
  pullRequest,
  parent,
}: ApprovedState): string => {
  const parentState =
    parent === undefined
      ? null
      : { number: parent.number, baseRefName: parent.baseRefName, stack: parent.stack ?? null };

  const state = {
    remote: remote ?? null,
    pushUrls,
    parent: parentState,
    pullRequestStack: pullRequest?.stack ?? null,
  };

  return createHash('sha256').update(JSON.stringify(state)).digest('hex');
};
