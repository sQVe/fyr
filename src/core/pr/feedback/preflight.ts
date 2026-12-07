import type { RunGit } from '../../git.ts';
import { readJob, readLatestAttempt, readRunJobs } from '../gh/gh.ts';
import type { PullRequestDetails, RunGh } from '../gh/gh.ts';
import type { BaselineCheck, BaselineComment, BaselineThread } from './baseline.ts';
import { findRefusals } from './gate.ts';
import { findUrlRewrites, isAncestor, isTagObject, resolveCommit } from './git.ts';
import { readLive } from './live.ts';
import type { LivePullRequest } from './live.ts';
import type { PlannedPush, PlannedWrites, SummarySources } from './writes.ts';

// `already` says that the target holds the planned state, so publish has nothing to send for it.
export type WriteState = 'planned' | 'already';

interface CheckedPush {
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
interface Drift {
  kind: 'drift';
  text: string;
}

// A refusal is a planned write that the publish rules forbid.
export type Problem = Drift | { kind: 'refused'; text: string };

// A clear preflight hands on what it read, so each later write rereads only its own target.
export type Preflight =
  | { outcome: 'clear'; writes: CheckedWrite[]; live: LivePullRequest }
  | { outcome: 'stopped'; problems: Problem[] };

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

interface CheckedThread {
  target: ThreadTarget;
  liveThread: LiveThread | undefined;
  state: ThreadState | Drift;
}

export interface PreflightEffects {
  runGh: RunGh;
  runGit: RunGit;
}

const drift = (text: string): Drift => ({ kind: 'drift', text });

const findState = (isInPlace: boolean): WriteState => (isInPlace ? 'already' : 'planned');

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

const checkHead = (writes: PlannedWrites, live: LivePullRequest) => {
  const { push, pullRequest } = writes;
  const { headRefName, headRefOid, headRepositoryUrl } = live.details;
  const target = checkHeadTarget(pullRequest.headRefOid, push?.sha, headRefOid);
  const holdsTarget = typeof target === 'string';
  const liveRepository = headRepositoryUrl ?? null;
  const problems: Drift[] = [];

  if (!holdsTarget) {
    problems.push(target);
  }

  if (headRefName !== pullRequest.headRefName) {
    problems.push(
      drift(`the head branch is ${headRefName}, and the document has ${pullRequest.headRefName}`),
    );
  }

  if (liveRepository !== pullRequest.headRepositoryUrl) {
    problems.push(
      drift(
        `the head repository is ${String(liveRepository)}, and the document has ${String(pullRequest.headRepositoryUrl)}`,
      ),
    );
  }

  const state = holdsTarget && problems.length === 0 ? target : undefined;

  return { state, problems };
};

// git sends a push, and reads its target, at the URL that its `insteadOf` and `pushInsteadOf` rules
// make of the URL of the head repository. That URL can name another repository.
export const findPushRewrite = (push: PlannedPush | undefined, runGit: RunGit): Problem[] => {
  if (push === undefined) {
    return [];
  }

  return findUrlRewrites(push.url, runGit).map((rule) => ({
    kind: 'refused',
    text: `git rewrites the URL ${push.url} by ${rule}, so the push could reach another repository`,
  }));
};

// The lease of the push names the head of the document, so git needs both commits to tell whether
// the push only adds commits.
const checkPush = (
  writes: PlannedWrites,
  state: WriteState,
  runGit: RunGit,
): CheckedPush | undefined => {
  const { push, pullRequest } = writes;
  const baselineHead = pullRequest.headRefOid;

  if (push === undefined) {
    return undefined;
  }

  if (resolveCommit(push.sha, runGit) !== push.sha) {
    if (isTagObject(push.sha, runGit)) {
      throw new Error(`plan.push names ${push.sha}, which is a tag object; name the commit itself`);
    }

    throw new Error(`plan.push names ${push.sha}, which is no commit in this repository`);
  }

  if (resolveCommit(baselineHead, runGit) === undefined) {
    throw new Error(
      `this repository lacks ${baselineHead}, the head in the document; fetch it first`,
    );
  }

  return {
    kind: 'push',
    state,
    push,
    isForcePush: !isAncestor(baselineHead, push.sha, runGit),
  };
};

export const checkBodyTarget = (from: string, to: string, liveBody: string): Checked => {
  const isKnownBody = liveBody === from || liveBody === to;

  if (!isKnownBody) {
    return drift('the body of the pull request changed since the document was read');
  }

  return { kind: 'body', state: findState(liveBody === to), from, to };
};

const checkBody = (writes: PlannedWrites, live: LivePullRequest): Checked[] => {
  const to = writes.body;

  if (to === undefined) {
    return [];
  }

  return [checkBodyTarget(writes.pullRequest.body, to, live.details.body)];
};

const rerunDrift = (check: BaselineCheck, latest: number): Drift =>
  drift(
    `the run ${check.runId} is at attempt ${latest}, and the document has attempt ${check.attempt}`,
  );

// A new attempt also lists jobs that did not run again. Each job names the attempt it ran in.
const checkRerunReplay = (
  check: BaselineCheck,
  attempt: number,
  live: LivePullRequest,
  runGh: RunGh,
): Checked => {
  const { repository } = live.details;
  const { runId, name } = check;
  const jobs = readRunJobs(repository, { runId, attempt }, runGh);
  const [job, sibling] = jobs.filter((candidate) => candidate.name === name);

  if (sibling !== undefined) {
    return drift(`the run ${runId} has more than one job named ${name} in attempt ${attempt}`);
  }

  if (job !== undefined && readJob(repository, job.id, runGh).attempt === attempt) {
    return { kind: 'rerun', state: 'already', check };
  }

  return rerunDrift(check, attempt);
};

export const checkRerun = (check: BaselineCheck, live: LivePullRequest, runGh: RunGh): Checked => {
  const { runId, attempt } = check;
  const latest = readLatestAttempt(live.details.repository, runId, runGh);

  if (latest === attempt) {
    if (attempt > 1) {
      return {
        kind: 'refused',
        text: `the run ${runId} is at attempt ${attempt} and can only be rerun once`,
      };
    }

    return { kind: 'rerun', state: 'planned', check };
  }

  if (latest === attempt + 1) {
    return checkRerunReplay(check, latest, live, runGh);
  }

  return rerunDrift(check, latest);
};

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

const readThread = (
  thread: BaselineThread,
  writes: PlannedWrites,
  live: LivePullRequest,
): CheckedThread => {
  const target = makeThreadTarget(thread, writes);
  const liveThread = live.threads.find((candidate) => candidate.id === thread.id);
  const state = readThreadState(target, liveThread, live.details.viewer);

  return { target, liveThread, state };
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

const checkThreads = (writes: PlannedWrites, live: LivePullRequest) => {
  const checkedThreads = new Map<string, CheckedThread>();

  const checkThread = (thread: BaselineThread): CheckedThread => {
    const checked = checkedThreads.get(thread.id);

    if (checked !== undefined) {
      return checked;
    }

    const result = readThread(thread, writes, live);

    checkedThreads.set(thread.id, result);

    return result;
  };

  const answeredThreads: LiveThread[] = [];

  const replies = writes.replies.map(({ thread, body }): Checked => {
    const { liveThread, state } = checkThread(thread);

    if (liveThread !== undefined) {
      const hasPlannedReply = 'isReplied' in state && state.isReplied;
      const comments = hasPlannedReply ? liveThread.comments.slice(0, -1) : liveThread.comments;

      answeredThreads.push({ ...liveThread, comments });
    }

    return 'kind' in state
      ? state
      : { kind: 'reply', state: findState(state.isReplied), thread, body };
  });

  const resolves = writes.resolves.flatMap((thread): Checked[] => {
    const { state, target } = checkThread(thread);

    if ('kind' in state) {
      return target.reply === undefined ? [state] : [];
    }

    return [{ kind: 'resolve', state: findState(state.isResolved), thread }];
  });

  return { replies, resolves, answeredThreads };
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

const checkSummaryComment = (writes: PlannedWrites, live: LivePullRequest): Checked[] => {
  const { summaryComment } = writes;

  return summaryComment === undefined ? [] : [checkSummaryTarget(summaryComment, live)];
};

// Reads the pull request and checks every target of the plan before anything is written. A target
// must hold the state of the document, or the state that its planned write leaves.
export const checkPlan = (writes: PlannedWrites, effects: PreflightEffects): Preflight => {
  const { runGh, runGit } = effects;
  const live = readLive(writes, runGh);
  const openProblem = checkOpen(live.details);

  if (openProblem !== undefined) {
    return { outcome: 'stopped', problems: [openProblem] };
  }

  const { state: headState, problems: headDrift } = checkHead(writes, live);
  const holdsHead = headState !== undefined;
  const pushCheck = holdsHead ? checkPush(writes, headState, runGit) : undefined;
  const threads = checkThreads(writes, live);
  const checked: Checked[] = [...headDrift];

  if (pushCheck !== undefined) {
    checked.push(pushCheck, ...findPushRewrite(writes.push, runGit));
  }

  checked.push(
    ...checkBody(writes, live),
    ...writes.reruns.map((check) => checkRerun(check, live, runGh)),
    ...threads.replies,
    ...checkSummaryComment(writes, live),
    ...threads.resolves,
  );

  const refusals =
    writes.mode === 'validated' && holdsHead
      ? findRefusals(
          writes,
          live.details,
          {
            isForcePush: pushCheck?.isForcePush ?? false,
            answeredThreads: threads.answeredThreads,
          },
          effects,
        )
      : [];

  const problems: Problem[] = [];
  const ready: CheckedWrite[] = [];

  for (const result of checked) {
    if (result.kind === 'drift' || result.kind === 'refused') {
      problems.push(result);
    } else {
      ready.push(result);
    }
  }

  problems.push(...refusals.map((text): Problem => ({ kind: 'refused', text })));

  if (problems.length > 0) {
    return { outcome: 'stopped', problems };
  }

  return { outcome: 'clear', writes: ready, live };
};
