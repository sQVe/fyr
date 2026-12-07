import type { RunGit } from '../../git.ts';
import {
  addPullRequestComment,
  GhExitError,
  readConversationComments,
  readReviewThreads,
  replyToThread,
  rerunJob,
  resolveThread,
  updatePullRequestBody,
} from '../gh/gh.ts';
import type { RunGh } from '../gh/gh.ts';
import { readRemoteHead } from './git.ts';
import { readLiveDetails } from './live.ts';
import type { LivePullRequest } from './live.ts';
import {
  checkBodyTarget,
  checkRerun,
  drift,
  checkSummaryTarget,
  recheckThread,
} from './preflight.ts';
import type { Checked, CheckedWrite, Problem, WriteState } from './preflight.ts';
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

// GitHub asks for at least one second between writes, to stay under its secondary rate limit.
const writePauseMilliseconds = 1000;

const toState = (checked: Checked): WriteState | Problem =>
  'state' in checked ? checked.state : checked;

// The lease of the push names the head of the document, so only that head or the pushed one hold.
const recheckPush = (push: PlannedPush, context: SendContext): WriteState | Problem => {
  const remoteHead = readRemoteHead(push.url, push.branch, context.effects.runGit);
  const baselineHead = context.writes.pullRequest.headRefOid;

  if (remoteHead === push.sha) {
    return 'already';
  }

  if (remoteHead === baselineHead) {
    return 'planned';
  }

  return drift(
    `the head branch points at ${String(remoteHead)}, and the document has ${baselineHead}`,
  );
};

// Reads the target of one write again and says whether it still holds the state of the document,
// or the state that the write leaves.
const recheck = (write: CheckedWrite, context: SendContext): WriteState | Problem => {
  const { writes, live, effects } = context;
  const { runGh } = effects;
  const target = { repository: live.details.repository, number: writes.pullRequest.number };

  if (write.kind === 'push') {
    return recheckPush(write.push, context);
  }

  if (write.kind === 'body') {
    const details = readLiveDetails(writes, runGh);

    return toState(checkBodyTarget(write.from, write.to, details.body));
  }

  if (write.kind === 'rerun') {
    return toState(checkRerun(write.check, live, runGh));
  }

  if (write.kind === 'summaryComment') {
    const comments = readConversationComments(target, runGh);

    return toState(checkSummaryTarget(write, { ...live, comments }));
  }

  const threads = readReviewThreads(target, runGh);

  return toState(recheckThread(write, writes, { ...live, threads }));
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

// gh ends the message of a refused REST request with its HTTP status, as in `(HTTP 422)`.
const isRefusedRequest = (error: unknown): boolean =>
  error instanceof GhExitError && /\(HTTP 4\d\d\)/u.test(error.message);

const recheckAfterFailure = (
  write: CheckedWrite,
  context: SendContext,
): WriteState | Problem | undefined => {
  try {
    return recheck(write, context);
  } catch {
    return undefined;
  }
};

// A write whose call failed may still have landed, so its target is read again. A rerun starts its
// attempt after GitHub answers, so a lost answer leaves a rerun that has not shown unknown.
const settleFailedWrite = (
  write: CheckedWrite,
  error: unknown,
  context: SendContext,
): WriteOutcome => {
  const state = recheckAfterFailure(write, context);

  if (state === 'already') {
    return 'landed';
  }

  // A target that changed in another way, or that cannot be read, may hold the write or not.
  if (state !== 'planned') {
    return 'unknown';
  }

  const isLostRerun = write.kind === 'rerun' && !isRefusedRequest(error);

  return isLostRerun ? 'unknown' : 'not sent';
};

const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const halt = (
  reports: WriteReport[],
  stopped: WriteReport,
  rest: CheckedWrite[],
  reason: string,
): SendResult => ({
  outcome: 'halted',
  reports: [...reports, stopped, ...rest.map((write) => ({ write, outcome: 'not sent' as const }))],
  reason,
});

// Sends the writes in their order and stops at the first one that drifted or failed. A failed read
// before the first write call is passed on, because nothing was sent then.
export const sendWrites = (
  checkedWrites: CheckedWrite[],
  writes: PlannedWrites,
  live: LivePullRequest,
  effects: SendEffects,
): SendResult => {
  const context = { writes, live, effects };
  const reports: WriteReport[] = [];
  let hasSent = false;

  for (const [index, write] of checkedWrites.entries()) {
    const rest = checkedWrites.slice(index + 1);
    let state: WriteState | Problem;

    try {
      state = recheck(write, context);
    } catch (error) {
      if (!hasSent) {
        throw error;
      }

      return halt(reports, { write, outcome: 'not sent' }, rest, describeError(error));
    }

    if (state === 'already') {
      reports.push({ write, outcome: 'already' });

      continue;
    }

    if (state !== 'planned') {
      return halt(reports, { write, outcome: 'not sent' }, rest, state.text);
    }

    if (hasSent) {
      effects.sleep(writePauseMilliseconds);
    }

    hasSent = true;

    try {
      send(write, context);
    } catch (error) {
      const outcome = settleFailedWrite(write, error, context);

      return halt(reports, { write, outcome }, rest, describeError(error));
    }

    reports.push({ write, outcome: 'landed' });
  }

  return { outcome: 'published', reports };
};
