import { Effect } from 'effect';

import type { Git, GitCommandError } from '../../git.ts';
import type { Gh } from '../gh/gh.ts';
import type { BaselineThread } from './baseline.ts';
import { isAncestor, isTagObject, resolveCommit } from './git.ts';
import { inputError } from './json.ts';
import type { PublishInputError } from './json.ts';
import { readLive } from './live.ts';
import type { GhFailure, LivePullRequest } from './live.ts';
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
  Problem,
  WriteState,
} from './targets.ts';
import type { PlannedWrites } from './writes.ts';

// A clear preflight hands on what it read, so each later write rereads only its own target.
export type Preflight =
  | { outcome: 'clear'; writes: CheckedWrite[]; live: LivePullRequest }
  | { outcome: 'stopped'; problems: Problem[] };

export type PreflightError = GhFailure | GitCommandError | PublishInputError;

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

// The plan was judged against the diff and the rules of one base branch.
const checkBaseBranch = (writes: PlannedWrites, live: LivePullRequest): Drift[] => {
  const { baseRefName } = live.details;
  const judged = writes.pullRequest.baseRefName;

  if (baseRefName === judged) {
    return [];
  }

  return [drift(`the base branch is ${baseRefName}, and the document has ${judged}`)];
};

// The lease of the push names the head of the document, so git needs both commits to tell whether
// the push only adds commits.
const checkPush = Effect.fn('checkPush')(function* (
  writes: PlannedWrites,
  state: WriteState,
): Effect.fn.Return<CheckedPush | undefined, GitCommandError | PublishInputError, Git> {
  const { push, pullRequest } = writes;
  const baselineHead = pullRequest.headRefOid;

  if (push === undefined) {
    return undefined;
  }

  if ((yield* resolveCommit(push.sha)) !== push.sha) {
    if (yield* isTagObject(push.sha)) {
      return yield* inputError(
        `plan.push names ${push.sha}, which is a tag object; name the commit itself`,
      );
    }

    return yield* inputError(`plan.push names ${push.sha}, which is no commit in this repository`);
  }

  if ((yield* resolveCommit(baselineHead)) === undefined) {
    return yield* inputError(
      `this repository lacks ${baselineHead}, the head in the document; fetch it first`,
    );
  }

  const isFastForward = yield* isAncestor(baselineHead, push.sha);

  return { kind: 'push', state, push, isForcePush: !isFastForward };
});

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

  const replies = writes.replies.map(({ thread, body }): Checked => {
    const { state } = checkThread(thread);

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

  return { replies, resolves };
};

const checkSummaryComment = (writes: PlannedWrites, live: LivePullRequest): Checked[] => {
  const { summaryComment } = writes;

  return summaryComment === undefined ? [] : [checkSummaryTarget(summaryComment, live)];
};

// Reads the pull request and checks every target of the plan before anything is written. A target
// must hold the state of the document, or the state that its planned write leaves.
export const checkPlan = Effect.fn('checkPlan')(function* (
  writes: PlannedWrites,
): Effect.fn.Return<Preflight, PreflightError, Gh | Git> {
  const live = yield* readLive(writes);
  const openProblem = checkOpen(live.details);

  if (openProblem !== undefined) {
    return { outcome: 'stopped', problems: [openProblem] };
  }

  const { state: headState, problems: headDrift } = checkHead(writes, live);
  const baseDrift = checkBaseBranch(writes, live);
  const canCheckPush = headState !== undefined && baseDrift.length === 0;
  const pushCheck = canCheckPush ? yield* checkPush(writes, headState) : undefined;
  const threads = checkThreads(writes, live);
  const checked: Checked[] = [...baseDrift, ...headDrift];

  if (pushCheck !== undefined) {
    checked.push(pushCheck, ...(yield* findPushRewrite(pushCheck.push)));
  }

  const rerunsToCheck = baseDrift.length === 0 ? writes.reruns : [];
  const reruns = yield* Effect.forEach(rerunsToCheck, (check) => checkRerun(check, live));

  checked.push(
    ...checkBody(writes, live),
    ...reruns,
    ...threads.replies,
    ...checkSummaryComment(writes, live),
    ...threads.resolves,
  );

  const problems: Problem[] = [];
  const ready: CheckedWrite[] = [];

  for (const result of checked) {
    if (result.kind === 'drift' || result.kind === 'refused') {
      problems.push(result);
    } else {
      ready.push(result);
    }
  }

  if (problems.length > 0) {
    return { outcome: 'stopped', problems };
  }

  return { outcome: 'clear', writes: ready, live };
});
