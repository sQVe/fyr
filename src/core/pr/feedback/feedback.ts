import { Effect } from 'effect';
import type { FileSystem } from 'effect';
import type { PlatformError } from 'effect/PlatformError';

import { readPullRequestDetails } from '../gh/gh.ts';
import type {
  Gh,
  GhCommandError,
  GhResponseError,
  PullRequestDetails,
  PullRequestState,
} from '../gh/gh.ts';
import { makeAuthorKinds } from './authors.ts';
import { readFeedbackChecks } from './checks.ts';
import type { FeedbackCheck } from './checks.ts';
import { readFeedbackComments, readFeedbackReviews, readFeedbackThreads } from './discussion.ts';
import type { FeedbackComment, FeedbackReview, FeedbackThread } from './discussion.ts';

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

export { findDigestProblem } from './plan.ts';
export type { Problem as PublishProblem } from './targets.ts';
export { describePreview, describeProblems, describeReports } from './preview.ts';
export { previewPublish, publishFeedback } from './publish.ts';
export type { PublishEffects, PublishResult } from './publish.ts';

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
// The full failed logs go to a new folder in `temporaryFolder`.
export const readFeedback = Effect.fn('readFeedback')(function* (
  number: number,
  temporaryFolder: string,
): Effect.fn.Return<
  FeedbackDocument,
  GhCommandError | GhResponseError | PlatformError,
  Gh | FileSystem.FileSystem
> {
  const details = yield* readPullRequestDetails(number);
  const { repository, baseRefName } = details;
  const target = { repository, number };
  const findKind = makeAuthorKinds(repository);
  const threads = yield* readFeedbackThreads(target, findKind);
  const reviews = yield* readFeedbackReviews(target, findKind);
  const comments = yield* readFeedbackComments(target);
  const failingChecks = yield* readFeedbackChecks({ ...target, baseRefName }, temporaryFolder);

  return {
    pullRequest: describePullRequest(details),
    threads,
    reviews,
    comments,
    failingChecks,
  };
});
