import { Effect } from 'effect';

import { readPullRequest } from '../src/core/pr/gh/gh.ts';
import type { BotReview, PullRequestFacts } from '../src/core/pr/gh/gh.ts';
import { withGh } from './ghService.ts';
import {
  baseHead,
  head,
  makePullRequestResponse,
  pullRequestId,
  pullRequestUrl,
} from './pullRequestResponse.ts';

// A bot and the state of its review. A bot that reviewed the head has one review of it, unless
// `reviewIdsOnHead` names its reviews.
export const botReview = (
  login: string,
  state: BotReview['state'],
  reviewIdsOnHead?: string[],
): BotReview => {
  const usualIds = state === 'this-head' ? [`review-${login}`] : [];

  return { login, state, reviewIdsOnHead: reviewIdsOnHead ?? usualIds };
};

export const readyFacts: PullRequestFacts = {
  id: pullRequestId,
  url: pullRequestUrl,
  state: 'open',
  head,
  baseHead,
  changedFiles: ['src/cli.ts', 'docs/development.md'],
  isDraft: false,
  missingCheckNames: [],
  checks: [
    { name: 'Check', state: 'passed', isRequired: true },
    { name: 'Changeset required', state: 'passed', isRequired: true },
  ],
  botReviews: [botReview('copilot-pull-request-reviewer', 'this-head')],
  unresolvedThreads: 0,
  changesRequestedBy: [],
  mergeState: 'CLEAN',
  mergeable: 'MERGEABLE',
  requiresUpToDateBranch: false,
  activityByOthers: [],
};

// The facts that a ready gate reads from `output`, a response of gh.
export const parseFacts = (output: string): PullRequestFacts => {
  const reading = readPullRequest(30).pipe(withGh(() => output));

  return Effect.runSync(reading);
};

// The facts of the pull request of the fixture, with `changes` laid over its response.
export const read = (changes: Record<string, unknown> = {}): PullRequestFacts =>
  parseFacts(makePullRequestResponse(changes));
