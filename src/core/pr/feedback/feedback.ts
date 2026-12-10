import { Effect } from 'effect';
import type { FileSystem } from 'effect';
import type { PlatformError } from 'effect/PlatformError';

import { readPullRequestDetails, readWatchedPullRequest } from '../gh/gh.ts';
import type {
  Gh,
  GhCommandError,
  GhResponseError,
  PullRequestDetails,
  PullRequestFacts,
  PullRequestState,
} from '../gh/gh.ts';
import { listBlockers } from '../status.ts';
import { makeAuthorKinds } from './authors.ts';
import { documentVersion } from './baseline.ts';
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
  // `null` when the verdict read could not read the pull request.
  mergeState: string | null;
  body: string;
}

// What `fyr pr feedback <pr> --json` prints. A value that GitHub does not have is `null`, so every
// key is always present.
export interface FeedbackDocument {
  version: typeof documentVersion;
  pullRequest: FeedbackPullRequest;
  threads: FeedbackThread[];
  reviews: FeedbackReview[];
  comments: FeedbackComment[];
  failingChecks: FeedbackCheck[];
  // The verdict of `fyr pr status`: ready when no blocker is left.
  ready: boolean;
  blockers: string[];
}

export type { Problem as PublishProblem } from './targets.ts';
export { describePreview, describeProblems, describeReports } from './preview.ts';
export { previewPublish, publishFeedback } from './publish.ts';
export type { PublishReleaseError } from './publish.ts';
export type { PreviewResult, PublishResult } from './publish.ts';
export { findResultTag } from './result.ts';
export type { ResultTag } from './result.ts';

interface Verdict {
  mergeState: string | null;
  blockers: string[];
}

// A pull request that ended may have lost its base branch, and with it the rules that `pr status`
// judges, so it gets no verdict.
const judgeFacts = (details: PullRequestDetails, facts: PullRequestFacts): Verdict => {
  if (facts.state !== 'open') {
    return { mergeState: facts.mergeState, blockers: [`pull request is ${facts.state}`] };
  }

  if (facts.head !== details.headRefOid) {
    return { mergeState: null, blockers: [`head moved during the read: ${facts.head}`] };
  }

  return { mergeState: facts.mergeState, blockers: listBlockers(facts) };
};

// The verdict comes from a read that refuses a second page, as `fyr pr status` does. The document
// still holds every page, so a refused read becomes a blocker instead of a failed read.
const readVerdict = (details: PullRequestDetails) =>
  readWatchedPullRequest(details.repository, details.number).pipe(
    Effect.map((facts) => judgeFacts(details, facts)),
    Effect.catchTag('GhResponseError', (error) =>
      Effect.succeed<Verdict>({
        mergeState: null,
        blockers: [`verdict not read: ${error.message}`],
      }),
    ),
  );

const describePullRequest = (
  details: PullRequestDetails,
  verdict: Verdict,
): FeedbackPullRequest => ({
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
  mergeState: verdict.mergeState,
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
  const verdict = yield* readVerdict(details);
  const { blockers } = verdict;

  return {
    version: documentVersion,
    pullRequest: describePullRequest(details, verdict),
    threads,
    reviews,
    comments,
    failingChecks,
    ready: blockers.length === 0,
    blockers,
  };
});
