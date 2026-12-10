import { Effect } from 'effect';

import { readHeadPullRequests } from '../gh/gh.ts';
import type { Gh, GhCommandError, GhResponseError, HeadPullRequests } from '../gh/gh.ts';

// The open pull requests whose head is the branch in the repository that the push goes to, as
// `owner/name`. A fork can open a pull request from a branch of the same name, which is not ours.
export const readLive = Effect.fn('readLive')(function* (
  branch: string,
  headRepository: string,
): Effect.fn.Return<HeadPullRequests, GhCommandError | GhResponseError, Gh> {
  const read = yield* readHeadPullRequests(branch);
  const wanted = headRepository.toLowerCase();

  const pullRequests = read.pullRequests.filter(
    (pullRequest) => pullRequest.headRepository?.toLowerCase() === wanted,
  );

  return { ...read, pullRequests };
});
