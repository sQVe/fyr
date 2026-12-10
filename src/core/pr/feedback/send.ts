import type { RunGit } from '../../git.ts';
import {
  addPullRequestComment,
  isRefusedByGitHub,
  readConversationCommentsSync,
  readReviewsSync,
  readReviewThreadsSync,
  replyToThread,
  rerunJob,
  resolveThread,
  updatePullRequestBody,
} from '../gh/gh.ts';
import type { PullRequestDetails, RunGh } from '../gh/gh.ts';
import { readRemoteHead } from './git.ts';
import { readLiveDetails } from './live.ts';
import type { LivePullRequest } from './live.ts';
import {
  checkBodyTarget,
  checkHeadTarget,
  checkOpen,
  checkRerun,
  checkSummaryTarget,
  findPushRewrite,
  recheckThread,
} from './targets.ts';
import type { Checked, CheckedWrite, Problem, WriteState } from './targets.ts';
import type { PlannedPush, PlannedWrites } from './writes.ts';

// `not sent` is a write that GitHub does not hold, and `unknown` one that it may hold.
type WriteOutcome = 'landed' | 'already' | 'not sent' | 'unknown';

export interface WriteReport {
  write: CheckedWrite;
  outcome: WriteOutcome;
}

export type SendResult =
  | { outcome: 'published'; reports: WriteReport[] }
  | { outcome: 'halted'; reports: WriteReport[]; reason: string };

export interface SendEffects {
  runGh: RunGh;
  runGit: RunGit;
  sleep: (milliseconds: number) => void;
}

interface SendContext {
  writes: PlannedWrites;
  live: LivePullRequest;
  effects: SendEffects;
}

type SendCall =
  | { kind: 'sent' }
  | { kind: 'landedAfterFailure'; reason: string }
  | { kind: 'failed'; outcome: Exclude<WriteOutcome, 'landed'>; reason: string };

type WriteStep = { kind: 'report'; report: WriteReport } | { kind: 'end'; result: SendResult };

// GitHub asks for at least one second between writes, to stay under its secondary rate limit.
const writePauseMilliseconds = 1000;

const toState = (checked: Checked): WriteState | Problem =>
  'state' in checked ? checked.state : checked;

const recheckPush = (push: PlannedPush, context: SendContext): WriteState | Problem => {
  const { runGit } = context.effects;
  const [rewrite] = findPushRewrite(push, runGit);

  if (rewrite !== undefined) {
    return rewrite;
  }

  const remoteHead = readRemoteHead(push.url, push.branch, runGit);
  const baselineHead = context.writes.pullRequest.headRefOid;

  return checkHeadTarget(baselineHead, push.sha, remoteHead);
};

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
const readTarget = (write: CheckedWrite, context: SendContext): WriteState | Problem => {
  const { writes, live, effects } = context;
  const { runGh } = effects;
  const target = { repository: live.details.repository, number: writes.pullRequest.number };

  if (write.kind === 'push') {
    return recheckPush(write.push, context);
  }

  if (write.kind === 'body') {
    const { body } = readLiveDetails(writes, runGh);

    return toState(checkBodyTarget(write.from, write.to, body));
  }

  if (write.kind === 'rerun') {
    return toState(checkRerun(write.check, live, runGh));
  }

  if (write.kind === 'summaryComment') {
    const comments = readConversationCommentsSync(target, runGh);
    const reviews = readReviewsSync(target, runGh);

    return toState(checkSummaryTarget(write, { ...live, comments, reviews }));
  }

  const threads = readReviewThreadsSync(target, runGh);

  return toState(recheckThread(write, writes, { ...live, threads }));
};

// A write also needs the pull request open, and a GitHub write needs it at the head that the plan
// expects. The pull request is read after the target, so that read stays right before the write.
const recheck = (write: CheckedWrite, context: SendContext): WriteState | Problem => {
  const state = readTarget(write, context);

  if (typeof state !== 'string') {
    return state;
  }

  const details = readLiveDetails(context.writes, context.effects.runGh);
  const headProblem = write.kind === 'push' ? undefined : checkPullRequest(details, context.writes);

  return checkOpen(details) ?? headProblem ?? state;
};

const send = (write: CheckedWrite, context: SendContext): void => {
  const { writes, live, effects } = context;
  const { runGh } = effects;
  const pullRequestId = writes.pullRequest.id;

  if (write.kind === 'push') {
    effects.runGit(write.push.gitArguments);
  } else if (write.kind === 'body') {
    updatePullRequestBody(pullRequestId, write.to, runGh);
  } else if (write.kind === 'rerun') {
    rerunJob(live.details.repository, write.check.jobId, runGh);
  } else if (write.kind === 'reply') {
    replyToThread(write.thread.id, write.body, runGh);
  } else if (write.kind === 'summaryComment') {
    addPullRequestComment(pullRequestId, write.body, runGh);
  } else {
    resolveThread(write.thread.id, runGh);
  }
};

// After a failed call, only the target tells whether a write is in place. The pull request may have
// moved since, which does not undo the write.
const readTargetAfterFailure = (
  write: CheckedWrite,
  context: SendContext,
): WriteState | Problem | undefined => {
  try {
    return readTarget(write, context);
  } catch {
    return undefined;
  }
};

// A rerun, a reply or a summary comment that GitHub applies after a lost answer would be sent twice
// by a second run. Sending a body, a resolve or a leased push again changes nothing.
const isUnsafeToRepeat = (write: CheckedWrite): boolean =>
  write.kind === 'rerun' || write.kind === 'reply' || write.kind === 'summaryComment';

// git prints this status, untranslated, when it refuses a push because its lease does not hold.
const staleLeasePattern = /\[rejected\].*\(stale info\)/u;

const isRefusedLease = (write: CheckedWrite, error: unknown): boolean =>
  write.kind === 'push' && error instanceof Error && staleLeasePattern.test(error.message);

// A write whose call failed may still have landed, so its target is read again. GitHub may apply a
// write after the answer is lost, so a target that lacks it does not prove that it is absent.
const settleFailedWrite = (
  write: CheckedWrite,
  error: unknown,
  context: SendContext,
): WriteOutcome => {
  if (isRefusedLease(write, error) || isRefusedByGitHub(error)) {
    return 'not sent';
  }

  const state = readTargetAfterFailure(write, context);

  if (state === 'already') {
    return 'landed';
  }

  // A target that changed in another way, or that cannot be read, may hold the write or not.
  if (state !== 'planned') {
    return 'unknown';
  }

  return isUnsafeToRepeat(write) ? 'unknown' : 'not sent';
};

const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const halt = (
  reports: WriteReport[],
  stopped: WriteReport,
  rest: CheckedWrite[],
  reason: string,
): WriteStep => {
  const notSent = rest.map((write) => ({ write, outcome: 'not sent' as const }));

  return {
    kind: 'end',
    result: { outcome: 'halted', reports: [...reports, stopped, ...notSent], reason },
  };
};

// GitHub moves the head of the pull request a moment after a push, and at times only seconds later.
// The pauses before each read of that head add up to 15 seconds. The first pause also serves as the
// pause before the next write, so it must not be shorter than `writePauseMilliseconds`.
const pushConfirmFirstPauseMilliseconds = 1000;

const pushConfirmReads = 4;

const pushConfirmPausesMilliseconds = Array.from(
  { length: pushConfirmReads },
  (_, index) => pushConfirmFirstPauseMilliseconds * 2 ** index,
);

// git reports on the branch that it pushed to, so a push counts as landed only once the pull request
// shows its commit. A read whose answer was lost is read again after the next pause, and a read that
// GitHub refused ends the wait. It returns the reason that the push is unknown, if any.
const confirmPush = (push: PlannedPush, context: SendContext): string | undefined => {
  const { writes, effects } = context;
  let reason = '';

  for (const pause of pushConfirmPausesMilliseconds) {
    effects.sleep(pause);

    try {
      const { headRefOid } = readLiveDetails(writes, effects.runGh);

      if (headRefOid === push.sha) {
        return undefined;
      }

      reason = `the head of the pull request is ${headRefOid} after the push of ${push.sha}`;
    } catch (error) {
      reason = describeError(error);

      if (isRefusedByGitHub(error)) {
        return reason;
      }
    }
  }

  return reason;
};

// After a write call that failed but landed, the run sends nothing more. Each later write that is
// in place already is `already`, and the run ends as published when every one of them is.
const settleRest = (
  reports: WriteReport[],
  rest: CheckedWrite[],
  reason: string,
  context: SendContext,
): SendResult => {
  const restReports = rest.map((write): WriteReport => {
    const isInPlace = readTargetAfterFailure(write, context) === 'already';
    const outcome = isInPlace ? 'already' : 'not sent';

    return { write, outcome };
  });

  const allReports = [...reports, ...restReports];
  const isAllInPlace = restReports.every(({ outcome }) => outcome === 'already');

  return isAllInPlace
    ? { outcome: 'published', reports: allReports }
    : { outcome: 'halted', reports: allReports, reason };
};

const sendOne = (write: CheckedWrite, context: SendContext): SendCall => {
  try {
    send(write, context);

    return { kind: 'sent' };
  } catch (error) {
    const outcome = settleFailedWrite(write, error, context);
    const reason = describeError(error);

    return outcome === 'landed'
      ? { kind: 'landedAfterFailure', reason }
      : { kind: 'failed', outcome, reason };
  }
};

const hasSent = (reports: WriteReport[]): boolean =>
  reports.some(({ outcome }) => outcome === 'landed');

// `confirmPush` has paused after a push already.
const isPauseDue = (reports: WriteReport[]): boolean => {
  const last = reports.at(-1);

  return last?.outcome === 'landed' && last.write.kind !== 'push';
};

// Reads the target of one write again and sends the write when it is still planned. A failed read
// before the first write call is passed on, because nothing was sent then.
const recheckAndSend = (
  write: CheckedWrite,
  rest: CheckedWrite[],
  reports: WriteReport[],
  context: SendContext,
): WriteStep => {
  let state: WriteState | Problem;

  try {
    state = recheck(write, context);
  } catch (error) {
    if (!hasSent(reports)) {
      throw error;
    }

    return halt(reports, { write, outcome: 'not sent' }, rest, describeError(error));
  }

  if (state === 'already') {
    return { kind: 'report', report: { write, outcome: 'already' } };
  }

  if (state !== 'planned') {
    return halt(reports, { write, outcome: 'not sent' }, rest, state.text);
  }

  const call = sendOne(write, context);

  if (call.kind === 'failed') {
    return halt(reports, { write, outcome: call.outcome }, rest, call.reason);
  }

  const pushProblem = write.kind === 'push' ? confirmPush(write.push, context) : undefined;

  if (pushProblem !== undefined) {
    return halt(reports, { write, outcome: 'unknown' }, rest, pushProblem);
  }

  const report: WriteReport = { write, outcome: 'landed' };

  if (call.kind === 'landedAfterFailure') {
    return { kind: 'end', result: settleRest([...reports, report], rest, call.reason, context) };
  }

  return { kind: 'report', report };
};

// Sends the writes in their order and stops at the first one that drifted or failed.
export const sendWrites = (
  checkedWrites: CheckedWrite[],
  writes: PlannedWrites,
  live: LivePullRequest,
  effects: SendEffects,
): SendResult => {
  const context = { writes, live, effects };
  const reports: WriteReport[] = [];

  for (const [index, write] of checkedWrites.entries()) {
    // The pause comes before the read, so the read stays right before the write.
    if (isPauseDue(reports)) {
      effects.sleep(writePauseMilliseconds);
    }

    const rest = checkedWrites.slice(index + 1);
    const step = recheckAndSend(write, rest, reports, context);

    if (step.kind === 'end') {
      return step.result;
    }

    reports.push(step.report);
  }

  return { outcome: 'published', reports };
};
