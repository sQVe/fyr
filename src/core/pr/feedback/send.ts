import { Effect } from 'effect';

import type { Git, GitCommandError } from '../../git.ts';
import {
  checkBodyTarget,
  findPushRewrite,
  makeBodyWriter,
  makePushWriter,
} from '../../publish/publish.ts';
import type {
  PlannedPush,
  Problem,
  ReadError,
  WriteReport as EngineWriteReport,
  WriteSender,
  WriteState,
} from '../../publish/publish.ts';
import type { Gh, PullRequestDetails } from '../gh/gh.ts';
import {
  addPullRequestComment,
  readConversationComments,
  readReviews,
  readReviewThreads,
  replyToThread,
  rerunJob,
  resolveThread,
} from '../gh/gh.ts';
import { readRemoteHead } from './git.ts';
import { readLiveDetails } from './live.ts';
import type { LivePullRequest } from './live.ts';
import {
  checkHeadTarget,
  checkOpen,
  checkRerun,
  checkSummaryTarget,
  recheckThread,
} from './targets.ts';
import type { Checked, CheckedWrite } from './targets.ts';
import type { PlannedWrites } from './writes.ts';

export type WriteReport = EngineWriteReport<CheckedWrite>;

interface SendContext {
  writes: PlannedWrites;
  live: LivePullRequest;
}

const toState = (checked: Checked): WriteState | Problem =>
  'state' in checked ? checked.state : checked;

const recheckPush = Effect.fn('recheckPush')(function* (
  push: PlannedPush,
  context: SendContext,
): Effect.fn.Return<WriteState | Problem, GitCommandError, Git> {
  const [rewrite] = yield* findPushRewrite(push);

  if (rewrite !== undefined) {
    return rewrite;
  }

  const remoteHead = yield* readRemoteHead(push.url, push.branch);
  const baselineHead = context.writes.pullRequest.headRefOid;

  return checkHeadTarget(baselineHead, push.sha, remoteHead);
});

// The push goes first, so every later write expects the head that the plan pushes.
const checkPullRequest = (
  details: PullRequestDetails,
  writes: PlannedWrites,
): Problem | undefined => {
  const expectedHead = writes.push?.sha ?? writes.pullRequest.headRefOid;

  if (details.headRefOid !== expectedHead) {
    return {
      kind: 'drift',
      text: `the head is ${details.headRefOid}, and the plan expects ${expectedHead}`,
    };
  }

  return undefined;
};

// Reads the target of one write again and says whether it still holds the state of the document,
// or the state that the write leaves.
const readTarget = Effect.fn('readTarget')(function* (
  write: CheckedWrite,
  context: SendContext,
): Effect.fn.Return<WriteState | Problem, ReadError, Gh | Git> {
  const { writes, live } = context;
  const target = { repository: live.details.repository, number: writes.pullRequest.number };

  if (write.kind === 'push') {
    return yield* recheckPush(write.push, context);
  }

  if (write.kind === 'body') {
    const { body } = yield* readLiveDetails(writes);

    return toState(checkBodyTarget(write.from, write.to, body));
  }

  if (write.kind === 'rerun') {
    return toState(yield* checkRerun(write.check, live));
  }

  if (write.kind === 'summaryComment') {
    const comments = yield* readConversationComments(target);
    const reviews = yield* readReviews(target);

    return toState(checkSummaryTarget(write, { ...live, comments, reviews }));
  }

  const threads = yield* readReviewThreads(target);

  return toState(recheckThread(write, writes, { ...live, threads }));
});

// A write also needs the pull request open, and a GitHub write needs it at the head that the plan
// expects. The pull request is read after the target, so that read stays right before the write.
const recheck = Effect.fn('recheck')(function* (
  write: CheckedWrite,
  context: SendContext,
): Effect.fn.Return<WriteState | Problem, ReadError, Gh | Git> {
  const state = yield* readTarget(write, context);

  if (typeof state !== 'string') {
    return state;
  }

  const details = yield* readLiveDetails(context.writes);
  const headProblem = write.kind === 'push' ? undefined : checkPullRequest(details, context.writes);

  return checkOpen(details) ?? headProblem ?? state;
});

// A rerun, a reply or a summary comment that GitHub applies after a lost answer would be sent twice
// by a second run. Sending a resolve again changes nothing.
const makeWriter = (write: CheckedWrite, { writes, live }: SendContext) => {
  const pullRequestId = writes.pullRequest.id;

  if (write.kind === 'push') {
    const readHead = Effect.map(readLiveDetails(writes), ({ headRefOid }) => headRefOid);

    return makePushWriter(write.push, readHead);
  }

  if (write.kind === 'body') {
    return makeBodyWriter(pullRequestId, write.to);
  }

  if (write.kind === 'rerun') {
    const send = rerunJob(live.details.repository, write.check.jobId);

    return { send, isUnsafeToRepeat: true };
  }

  if (write.kind === 'reply') {
    return { send: replyToThread(write.thread.id, write.body), isUnsafeToRepeat: true };
  }

  if (write.kind === 'summaryComment') {
    return { send: addPullRequestComment(pullRequestId, write.body), isUnsafeToRepeat: true };
  }

  return { send: resolveThread(write.thread.id), isUnsafeToRepeat: false };
};

export const makeSender = (writes: PlannedWrites, live: LivePullRequest) => {
  const context = { writes, live };

  return (write: CheckedWrite): WriteSender => ({
    ...makeWriter(write, context),
    recheck: recheck(write, context),
    readTarget: readTarget(write, context),
  });
};
