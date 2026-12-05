import type { PullRequestFacts } from '../src/core/pr/gh.ts';
import { head, pullRequestUrl } from './pullRequestResponse.ts';

// The facts of an open pull request that is ready.
export const readyFacts: PullRequestFacts = {
  url: pullRequestUrl,
  state: 'open',
  head,
  isDraft: false,
  missingCheckNames: [],
  checks: [
    { name: 'Check', state: 'passed', isRequired: true },
    { name: 'Changeset required', state: 'passed', isRequired: true },
  ],
  botReviews: [{ login: 'copilot-pull-request-reviewer', state: 'this-head' }],
  unresolvedThreads: 0,
  changesRequestedBy: [],
  mergeState: 'CLEAN',
  mergeable: 'MERGEABLE',
  requiresUpToDateBranch: false,
  activityByOthers: [],
};
