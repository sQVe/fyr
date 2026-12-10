import { Effect } from 'effect';

import type { Git, GitCommandError } from '../../git.ts';
import { readJob, readLatestAttempt, readRunJobs } from '../gh/gh.ts';
import type { Gh, PullRequestDetails } from '../gh/gh.ts';
import type { BaselineCheck, BaselineComment, BaselineThread } from './baseline.ts';
import { findUrlRewrites } from './git.ts';
import type { GhFailure, LivePullRequest } from './live.ts';
import type { PlannedPush, PlannedWrites, SummarySources } from './writes.ts';

// `already` says that the target holds the planned state, so publish has nothing to send for it.
export type WriteState = 'planned' | 'already';

export interface CheckedPush {
  kind: 'push';
  state: WriteState;
  push: PlannedPush;
  isForcePush: boolean;
}

export type CheckedWrite =
  | CheckedPush
  | { kind: 'body'; state: WriteState; from: string; to: string }
  | { kind: 'rerun'; state: WriteState; check: BaselineCheck }
  | { kind: 'reply'; state: WriteState; thread: BaselineThread; body: string }
  | { kind: 'summaryComment'; state: WriteState; body: string; sources: SummarySources }
  | { kind: 'resolve'; state: WriteState; thread: BaselineThread };

// A target that left the state of the document.
export interface Drift {
  kind: 'drift';
  text: string;
}

// A refusal is a planned write that the publish rules forbid.
export type Problem = Drift | { kind: 'refused'; text: string };

export type Checked = CheckedWrite | Problem;

type LiveThread = LivePullRequest['threads'][number];

// A comment of a thread, a top-level comment or a review summary, as the pull request holds it now.
interface LiveComment {
  id: string;
  body: string;
  lastEditedAt: string | undefined;
}

interface ThreadTarget {
  thread: BaselineThread;
  // The reply that the plan holds for the thread, and whether the plan resolves it.
  reply: string | undefined;
  resolves: boolean;
}

interface ThreadState {
  isReplied: boolean;
  isResolved: boolean;
}

export interface CheckedThread {
  target: ThreadTarget;
  state: ThreadState | Drift;
}

export const drift = (text: string): Drift => ({ kind: 'drift', text });

export const findState = (isInPlace: boolean): WriteState => (isInPlace ? 'already' : 'planned');

export const checkOpen = (details: PullRequestDetails): Drift | undefined =>
  details.state === 'open' ? undefined : drift(`the pull request is ${details.state}`);

export const checkHeadTarget = (
  baselineHead: string,
  pushSha: string | undefined,
  head: string | undefined,
): WriteState | Drift => {
  if (head !== undefined && head === pushSha) {
    return 'already';
  }

  if (head === baselineHead) {
    return 'planned';
  }

  return drift(`the head is ${String(head)}, and the document has ${baselineHead}`);
};

// git sends a push, and reads its target, at the URL that its `insteadOf` and `pushInsteadOf` rules
// make of the URL of the head repository. That URL can name another repository.
export const findPushRewrite = (
  push: PlannedPush,
): Effect.Effect<Problem[], GitCommandError, Git> =>
  Effect.map(findUrlRewrites(push.url), (rules) =>
    rules.map((rule) => ({
      kind: 'refused',
      text: `git rewrites the URL ${push.url} by ${rule}, so the push could reach another repository`,
    })),
  );

export const checkBodyTarget = (from: string, to: string, liveBody: string): Checked => {
  const isKnownBody = liveBody === from || liveBody === to;

  if (!isKnownBody) {
    return drift('the body of the pull request changed since the document was read');
  }

  return { kind: 'body', state: findState(liveBody === to), from, to };
};

const rerunDrift = (check: BaselineCheck, latest: number): Drift =>
  drift(
    `the run ${check.runId} is at attempt ${latest}, and the document has attempt ${check.attempt}`,
  );

// A new attempt also lists jobs that did not run again. Each job names the attempt it ran in.
const checkRerunReplay = Effect.fn('checkRerunReplay')(function* (
  check: BaselineCheck,
  attempt: number,
  live: LivePullRequest,
): Effect.fn.Return<Checked, GhFailure, Gh> {
  const { repository } = live.details;
  const { runId, name } = check;
  const jobs = yield* readRunJobs(repository, { runId, attempt });
  const [job, sibling] = jobs.filter((candidate) => candidate.name === name);

  if (sibling !== undefined) {
    return drift(`the run ${runId} has more than one job named ${name} in attempt ${attempt}`);
  }

  if (job === undefined) {
    return rerunDrift(check, attempt);
  }

  const { attempt: jobAttempt } = yield* readJob(repository, job.id);

  if (jobAttempt === attempt) {
    return { kind: 'rerun', state: 'already', check };
  }

  return rerunDrift(check, attempt);
});

// A plan can start a rerun only while the run is at its first attempt.
export const allowsRerun = (attempt: number): boolean => attempt === 1;

export const checkRerun = Effect.fn('checkRerun')(function* (
  check: BaselineCheck,
  live: LivePullRequest,
): Effect.fn.Return<Checked, GhFailure, Gh> {
  const { runId, attempt } = check;
  const latest = yield* readLatestAttempt(live.details.repository, runId);

  if (latest === attempt) {
    if (!allowsRerun(attempt)) {
      return {
        kind: 'refused',
        text: `the run ${runId} is at attempt ${attempt} and can only be rerun once`,
      };
    }

    return { kind: 'rerun', state: 'planned', check };
  }

  if (latest === attempt + 1) {
    return yield* checkRerunReplay(check, latest, live);
  }

  return rerunDrift(check, latest);
});

const isSameComment = (known: BaselineComment, live: LiveComment | undefined): boolean => {
  const lastEditedAt = live?.lastEditedAt ?? null;

  return [
    known.id === live?.id,
    known.body === live?.body,
    known.lastEditedAt === lastEditedAt,
  ].every(Boolean);
};

// The comments of a thread hold when they are those of the document, or those and one more: the
// planned reply, by the signed-in account. It says whether that reply is there, or nothing when
// the comments changed in any other way.
const findReply = (
  target: ThreadTarget,
  liveThread: LiveThread,
  viewer: string,
): boolean | undefined => {
  const known = target.thread.comments;
  const [added, later] = liveThread.comments.slice(known.length);

  const holdsKnown = known.every((comment, index) =>
    isSameComment(comment, liveThread.comments[index]),
  );

  if (!holdsKnown || later !== undefined) {
    return undefined;
  }

  if (added === undefined) {
    return false;
  }

  const isOwnReply = added.author?.login === viewer && added.body === target.reply;

  return isOwnReply ? true : undefined;
};

// A thread that the plan resolves may be resolved already, but only after its planned reply.
const isResolvedByPlan = (
  target: ThreadTarget,
  isReplied: boolean,
  isResolved: boolean,
): boolean => {
  const hasPlannedReply = target.reply === undefined || isReplied;

  return target.resolves && isResolved && hasPlannedReply;
};

const describeResolution = (isResolved: boolean): string => (isResolved ? 'resolved' : 'open');

// A thread holds its baseline when its comments hold and nobody but the plan resolved or opened it.
const readThreadState = (
  target: ThreadTarget,
  liveThread: LiveThread | undefined,
  viewer: string,
): ThreadState | Drift => {
  const { thread } = target;

  if (liveThread === undefined) {
    return drift(`the thread ${thread.id} is gone`);
  }

  const isReplied = findReply(target, liveThread, viewer);

  if (isReplied === undefined) {
    return drift(`the comments of the thread ${thread.id} changed since the document was read`);
  }

  const { isResolved } = liveThread;
  const holdsResolution = isResolved === thread.isResolved;

  if (!holdsResolution && !isResolvedByPlan(target, isReplied, isResolved)) {
    const now = describeResolution(isResolved);
    const before = describeResolution(thread.isResolved);

    return drift(`the thread ${thread.id} is ${now} now, and the document has it ${before}`);
  }

  return { isReplied, isResolved };
};

const makeThreadTarget = (thread: BaselineThread, writes: PlannedWrites): ThreadTarget => ({
  thread,
  reply: writes.replies.find((reply) => reply.thread.id === thread.id)?.body,
  resolves: writes.resolves.some(({ id }) => id === thread.id),
});

export const readThread = (
  thread: BaselineThread,
  writes: PlannedWrites,
  live: LivePullRequest,
): CheckedThread => {
  const target = makeThreadTarget(thread, writes);
  const liveThread = live.threads.find((candidate) => candidate.id === thread.id);
  const state = readThreadState(target, liveThread, live.details.viewer);

  return { target, state };
};

// Checks the thread of one write again, right before it is sent. A resolve needs the planned reply
// in place, so the only change to the thread since the document is the reply of this plan.
export const recheckThread = (
  write: Extract<CheckedWrite, { kind: 'reply' | 'resolve' }>,
  writes: PlannedWrites,
  live: LivePullRequest,
): Checked => {
  const { thread } = write;
  const { target, state } = readThread(thread, writes, live);

  if ('kind' in state) {
    return state;
  }

  if (write.kind === 'reply') {
    return { ...write, state: findState(state.isReplied) };
  }

  const lacksReply = target.reply !== undefined && !state.isReplied;

  if (lacksReply) {
    return drift(`the thread ${thread.id} lacks the planned reply`);
  }

  return { ...write, state: findState(state.isResolved) };
};

// A top-level comment or a review summary that the summary comment answers must still read as in
// the document. A new one can stay.
const findSourceDrift = (
  name: string,
  known: BaselineComment[],
  live: LiveComment[],
): Drift | undefined => {
  for (const comment of known) {
    const liveComment = live.find((candidate) => candidate.id === comment.id);

    if (liveComment === undefined) {
      return drift(`the ${name} ${comment.id} is gone`);
    }

    if (!isSameComment(comment, liveComment)) {
      return drift(`the ${name} ${comment.id} changed since the document was read`);
    }
  }

  return undefined;
};

// The summary comment is in place when a comment that the document does not know holds the planned
// text and is by the signed-in account.
export const checkSummaryTarget = (
  summaryComment: { body: string; sources: SummarySources },
  live: LivePullRequest,
): Checked => {
  const { body, sources } = summaryComment;
  const knownIds = new Set(sources.comments.map((comment) => comment.id));

  const sourceDrift =
    findSourceDrift('top-level comment', sources.comments, live.comments) ??
    findSourceDrift('review', sources.reviews, live.reviews);

  if (sourceDrift !== undefined) {
    return sourceDrift;
  }

  const matches = live.comments.filter(
    (comment) => comment.body === body && !knownIds.has(comment.id),
  );

  const otherComment = matches.find((comment) => comment.author !== live.details.viewer);

  if (otherComment !== undefined) {
    return drift(
      `the planned summary matches a new comment by another account (${otherComment.id})`,
    );
  }

  return { kind: 'summaryComment', state: findState(matches.length > 0), body, sources };
};
