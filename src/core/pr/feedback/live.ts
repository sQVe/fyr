import { Effect } from 'effect';

import { inputError } from '../../publish/publish.ts';
import type { PublishInputError, VerificationFilesResult } from '../../publish/publish.ts';
import {
  readConversationComments,
  readPullRequestDetails,
  readReviews,
  readReviewThreads,
} from '../gh/gh.ts';
import type {
  ConversationComment,
  Gh,
  GhCommandError,
  GhResponseError,
  PullRequestDetails,
  ReviewSummary,
  ReviewThread,
} from '../gh/gh.ts';
import type { PlannedWrites } from './writes.ts';

// What the pull request holds now, for the targets of a publish.
export interface LivePullRequest {
  details: PullRequestDetails;
  threads: ReviewThread[];
  comments: ConversationComment[];
  reviews: ReviewSummary[];
  // What the planned push changes in verification files, when the plan has a push.
  verificationFiles?: VerificationFilesResult;
}

export type GhFailure = GhCommandError | GhResponseError;

// gh reads the pull request of this number in the repository that it uses now. The node ID tells
// whether that is the pull request of the document.
export const readLiveDetails = Effect.fn('readLiveDetails')(function* (
  writes: PlannedWrites,
): Effect.fn.Return<PullRequestDetails, GhFailure | PublishInputError, Gh> {
  const { number, id, url } = writes.pullRequest;
  const details = yield* readPullRequestDetails(number);

  if (details.id !== id) {
    return yield* inputError(
      `gh reads ${details.url} as #${number}, and the document is about ${url}; ` +
        'run publish in the repository of the document',
    );
  }

  return details;
});

export const readLive = Effect.fn('readLive')(function* (
  writes: PlannedWrites,
): Effect.fn.Return<LivePullRequest, GhFailure | PublishInputError, Gh> {
  const { number } = writes.pullRequest;
  const details = yield* readLiveDetails(writes);
  const target = { repository: details.repository, number };
  const threads = yield* readReviewThreads(target);
  const comments = yield* readConversationComments(target);
  const reviews = yield* readReviews(target);

  return { details, threads, comments, reviews };
});
