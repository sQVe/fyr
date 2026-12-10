import { Effect } from 'effect';

import { drift } from '../../publish/publish.ts';
import type { Drift } from '../../publish/publish.ts';
import { readHeadPullRequests } from '../gh/gh.ts';
import type { Gh, GhCommandError, GhResponseError, HeadPullRequests } from '../gh/gh.ts';
import type { PublishPlan } from './plan.ts';

// The open pull requests whose head is the branch in the repository that the push goes to, as
// `owner/name`. A fork can open a pull request from a branch of the same name, which is not ours.
export const readLive = Effect.fn('readLive')(function* (
  plan: PublishPlan,
  headRepository: string,
): Effect.fn.Return<HeadPullRequests | Drift, GhCommandError | GhResponseError, Gh> {
  const read = yield* readHeadPullRequests(plan.branch);

  // gh picks its repository again for every call, so what a read shows may be of another repository
  // than the plan was written for, as after `gh repo set-default`. GitHub ignores case in a name.
  if (read.nameWithOwner.toLowerCase() !== plan.repository.toLowerCase()) {
    return drift(
      `gh uses the repository ${read.nameWithOwner}, and the plan has ${plan.repository}`,
    );
  }

  const wanted = headRepository.toLowerCase();

  const pullRequests = read.pullRequests.filter(
    (pullRequest) => pullRequest.headRepository?.toLowerCase() === wanted,
  );

  return { ...read, pullRequests };
});
