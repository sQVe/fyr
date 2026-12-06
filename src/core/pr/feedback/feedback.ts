import { readPullRequestDetails } from '../gh/gh.ts';
import type { PullRequestDetails, PullRequestState } from '../gh/gh.ts';
import { makeAuthorKinds } from './feedbackAuthors.ts';
import { readFeedbackChecks } from './feedbackChecks.ts';
import type { FeedbackCheck } from './feedbackChecks.ts';
import {
  readFeedbackComments,
  readFeedbackReviews,
  readFeedbackThreads,
} from './feedbackDiscussion.ts';
import type { FeedbackComment, FeedbackReview, FeedbackThread } from './feedbackDiscussion.ts';
import type { LogEffects } from './feedbackLog.ts';

interface FeedbackPullRequest {
  number: number;
  id: string;
  url: string;
  state: PullRequestState;
  isDraft: boolean;
  author: string | null;
  // The login of the signed-in account.
  viewer: string;
  baseRefName: string;
  // The commit that the base branch points at now.
  baseHead: string | null;
  headRefName: string;
  headRefOid: string;
  headRepositoryUrl: string | null;
  isCrossRepository: boolean;
  mergeable: string;
  body: string;
}

// What `fyr pr feedback <pr> --json` prints. A value that GitHub does not have is `null`, so every
// key is always present.
interface FeedbackDocument {
  pullRequest: FeedbackPullRequest;
  threads: FeedbackThread[];
  reviews: FeedbackReview[];
  comments: FeedbackComment[];
  failingChecks: FeedbackCheck[];
}

export { findDigestProblem } from './feedbackPlan.ts';
export type { Problem as PublishProblem } from './feedbackPreflight.ts';
export { describePreview, describeProblems } from './feedbackPreview.ts';
export { previewPublish, publishFeedback } from './feedbackPublish.ts';
export type { PublishEffects } from './feedbackPublish.ts';

export type FeedbackEffects = LogEffects;

const describePullRequest = (details: PullRequestDetails): FeedbackPullRequest => ({
  number: details.number,
  id: details.id,
  url: details.url,
  state: details.state,
  isDraft: details.isDraft,
  author: details.author ?? null,
  viewer: details.viewer,
  baseRefName: details.baseRefName,
  baseHead: details.baseHead ?? null,
  headRefName: details.headRefName,
  headRefOid: details.headRefOid,
  headRepositoryUrl: details.headRepositoryUrl ?? null,
  isCrossRepository: details.isCrossRepository,
  mergeable: details.mergeable,
  body: details.body,
});

// Reads everything the `pr-feedback` skill judges about one pull request. The first read finds the
// repository that gh uses, and every later read names it, so one document is about one repository.
export const readFeedback = (number: number, effects: FeedbackEffects): FeedbackDocument => {
  const { runGh } = effects;
  const details = readPullRequestDetails(number, runGh);
  const { repository, baseRefName } = details;
  const target = { repository, number };
  const findKind = makeAuthorKinds(repository, runGh);

  return {
    pullRequest: describePullRequest(details),
    threads: readFeedbackThreads(target, findKind, runGh),
    reviews: readFeedbackReviews(target, findKind, runGh),
    comments: readFeedbackComments(target, runGh),
    failingChecks: readFeedbackChecks({ ...target, baseRefName }, effects),
  };
};
