import type { RunGit } from '../../git.ts';
import type { RunGh } from '../gh/gh.ts';
import type { BaselineThread } from './baseline.ts';
import { findRefusals } from './gate.ts';
import { isAncestor, isTagObject, resolveCommit } from './git.ts';
import { readLive } from './live.ts';
import type { LivePullRequest } from './live.ts';
import {
  checkBodyTarget,
  checkHeadTarget,
  checkOpen,
  checkRerun,
  checkSummaryTarget,
  drift,
  findPushRewrite,
  findState,
  readThread,
} from './targets.ts';
import type {
  Checked,
  CheckedPush,
  CheckedThread,
  CheckedWrite,
  Drift,
  LiveThread,
  Problem,
  WriteState,
} from './targets.ts';
import type { PlannedWrites } from './writes.ts';

// A clear preflight hands on what it read, so each later write rereads only its own target.
export type Preflight =
  | { outcome: 'clear'; writes: CheckedWrite[]; live: LivePullRequest }
  | { outcome: 'stopped'; problems: Problem[] };

export interface PreflightEffects {
  runGh: RunGh;
  runGit: RunGit;
}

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

const checkBody = (writes: PlannedWrites, live: LivePullRequest): Checked[] => {
  const to = writes.body;

  if (to === undefined) {
    return [];
  }

  return [checkBodyTarget(writes.pullRequest.body, to, live.details.body)];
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
