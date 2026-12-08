import {
  readConversationCommentsSync,
  readPullRequestDetailsSync,
  readReviewsSync,
  readReviewThreadsSync,
} from '../gh/gh.ts';
import type {
  ConversationComment,
  PullRequestDetails,
  ReviewSummary,
  ReviewThread,
  RunGh,
} from '../gh/gh.ts';
import type { PlannedWrites } from './writes.ts';

// What the pull request holds now, for the targets of a publish.
export interface LivePullRequest {
  details: PullRequestDetails;
  threads: ReviewThread[];
  comments: ConversationComment[];
  reviews: ReviewSummary[];
}

// gh reads the pull request of this number in the repository that it uses now. The node ID tells
// whether that is the pull request of the document.
export const readLiveDetails = (writes: PlannedWrites, runGh: RunGh): PullRequestDetails => {
  const { number, id, url } = writes.pullRequest;
  const details = readPullRequestDetailsSync(number, runGh);

  if (details.id !== id) {
    throw new Error(
      `gh reads ${details.url} as #${number}, and the document is about ${url}; ` +
        'run publish in the repository of the document',
    );
  }

  return details;
};

export const readLive = (writes: PlannedWrites, runGh: RunGh): LivePullRequest => {
  const { number } = writes.pullRequest;
  const details = readLiveDetails(writes, runGh);
  const target = { repository: details.repository, number };

  return {
    details,
    threads: readReviewThreadsSync(target, runGh),
    comments: readConversationCommentsSync(target, runGh),
    reviews: readReviewsSync(target, runGh),
  };
};
