import type { BotReview, PullRequestFacts } from '../src/core/pr/gh.ts';
import { baseHead, head, pullRequestId, pullRequestUrl } from './pullRequestResponse.ts';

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

// The facts of an open pull request that is ready.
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
