import { Effect, FileSystem } from 'effect';

import type { Git, GitCommandError } from '../../git.ts';
import {
  checkPushTarget,
  drift,
  makeLeasedPush,
  recheckPushTarget,
} from '../../publish/publish.ts';
import type {
  CheckedPush,
  Drift,
  PlannedPush,
  Preflight,
  ReadError,
  StopProblem,
} from '../../publish/publish.ts';
import type { Gh, GhCommandError, GhResponseError } from '../gh/gh.ts';
import { checkParent, compareWithApproved, parsePushUrls, readPushUrls } from '../parent/parent.ts';
import { findApprovalProblem } from './approval.ts';
import { judgePullRequest } from './judge.ts';
import { readLive } from './live.ts';
import type { PublishPlan } from './plan.ts';
import type { SavedParent } from './savedParent.ts';
import { hideInProblem } from './text.ts';
import { planPullRequestWrites } from './writes.ts';
import type { PublishWrite } from './writes.ts';

export interface PlannedPublish {
  plan: PublishPlan;
  saved: SavedParent;
  // The token of the grant that the writes go out under, if any.
  token: string | undefined;
  files: FileSystem.FileSystem;
  // The URL of the pull request, once a read shows it.
  seen: { url: string | undefined };
}

// Where the push of a plan goes.
interface PushTarget {
  push: PlannedPush;
  // `owner/name` of the repository that the push goes to, and its owner.
  headRepository: string;
  headOwner: string;
}

export interface PublishTarget extends PushTarget {
  // The URL of the repository of the pull request.
  repositoryUrl: string;
}

type Check = Preflight<PublishWrite, PublishTarget>;

interface PushCheck {
  // Without a lease that differs from the head, the plan has no push to send.
  writes: CheckedPush[];
  problems: StopProblem[];
}

const stop = (problems: StopProblem[]): Check => ({
  outcome: 'stopped',
  problems: problems.map(hideInProblem),
});

const describeNumber = (number: number | undefined): string =>
  number === undefined ? 'no pull request' : `#${number}`;

const checkSavedPullRequest = (plan: PublishPlan, saved: SavedParent): Drift[] => {
  const savedNumber = saved.pullRequest?.number;
  const planNumber = plan.pullRequest?.number;

  if (savedNumber === planNumber) {
    return [];
  }

  const saidBySaved = describeNumber(savedNumber);
  const saidByPlan = describeNumber(planNumber);

  return [drift(`the parent output names ${saidBySaved}, and the plan names ${saidByPlan}`)];
};

const checkSavedParent = (plan: PublishPlan, saved: SavedParent): Drift[] => {
  const problems = saved.problems.map((problem) =>
    drift(`the parent output has a problem: ${problem}`),
  );

  if (saved.head !== plan.branch) {
    problems.push(
      drift(`the parent output is for the head ${saved.head}, and the plan has ${plan.branch}`),
    );
  }

  if (saved.base !== plan.base) {
    problems.push(
      drift(`the parent output is for the base ${saved.base}, and the plan has ${plan.base}`),
    );
  }

  return [...problems, ...checkSavedPullRequest(plan, saved)];
};

// Reads again what `fyr pr parent --sha256` checks, so a parent, stack or remote that changed since
// the saved output stops the publish.
const checkLiveParent = Effect.fn('checkLiveParent')(function* (
  plan: PublishPlan,
  digest: string,
): Effect.fn.Return<Drift[], GhCommandError | GhResponseError | GitCommandError, Gh | Git> {
  const result = yield* checkParent(plan.branch, plan.base);

  if (result.outcome === 'noStackTools') {
    return [drift(result.problem)];
  }

  return compareWithApproved(result.report, digest).problems.map(drift);
});

const findTarget = Effect.fn('findTarget')(function* (
  plan: PublishPlan,
  remote: string,
): Effect.fn.Return<PushTarget | StopProblem, GitCommandError, Git> {
  const urls = (yield* readPushUrls(remote)) ?? [];
  const [url, otherUrl] = urls;
  const repository = parsePushUrls(urls).repositories[0];

  if (url === undefined || otherUrl !== undefined) {
    const text = `the remote ${remote} has ${urls.length} push URLs, and publish needs exactly one`;

    return { kind: 'refused', text };
  }

  if (repository === undefined) {
    return { kind: 'refused', text: `the push URL of ${remote} names no repository on GitHub` };
  }

  const { owner, name } = repository;
  const push = makeLeasedPush({ sha: plan.head, url, branch: plan.branch, lease: plan.lease });

  return { push, headRepository: `${owner}/${name}`, headOwner: owner };
});

const checkRemoteBranch = Effect.fn('checkRemoteBranch')(function* (
  plan: PublishPlan,
  push: PlannedPush,
): Effect.fn.Return<PushCheck, ReadError, Git> {
  const state = yield* recheckPushTarget(push, 'the plan');

  if (typeof state !== 'string') {
    return { writes: [], problems: [state] };
  }

  const { checked, problems } = yield* checkPushTarget(push, state, 'the plan', 'plan.head');
  const writes = plan.lease === plan.head ? [] : [checked];

  return { writes, problems };
});

const findApproval = Effect.fn('findApproval')(function* (
  planned: PlannedPublish,
  request: Omit<Parameters<typeof findApprovalProblem>[0], 'token' | 'branch'>,
): Effect.fn.Return<StopProblem[], ReadError, Git> {
  const { token, plan, files } = planned;

  if (token === undefined) {
    return [];
  }

  const problem = yield* findApprovalProblem({ ...request, token, branch: plan.branch }).pipe(
    Effect.provideService(FileSystem.FileSystem, files),
  );

  return problem === undefined ? [] : [problem];
});

// Checks every target of the plan before anything is written. A target must hold what the plan read,
// or what its write leaves.
export const checkPublish = Effect.fn('checkPublish')(function* (
  planned: PlannedPublish,
): Effect.fn.Return<Check, ReadError, Gh | Git> {
  const { plan, saved } = planned;
  const savedProblems = checkSavedParent(plan, saved);

  if (savedProblems.length > 0) {
    return stop(savedProblems);
  }

  if (saved.remote === null) {
    return stop([{ kind: 'refused', text: 'the parent output names no push remote' }]);
  }

  const target = yield* findTarget(plan, saved.remote);

  if ('kind' in target) {
    return stop([target]);
  }

  const parentProblems = yield* checkLiveParent(plan, saved.digest);

  if (parentProblems.length > 0) {
    return stop(parentProblems);
  }

  const { headRepository, headOwner, push } = target;
  const live = yield* readLive(plan.branch, headRepository);
  const head = `${headRepository}:${plan.branch}`;
  const judged = judgePullRequest(plan, live.pullRequests, head);
  const remoteBranch = yield* checkRemoteBranch(plan, push);
  const { pullRequest } = judged;
  const approvalProblems = yield* findApproval(planned, { headRepository, live, pullRequest });
  const problems = [...judged.problems, ...remoteBranch.problems, ...approvalProblems];

  if (problems.length > 0) {
    return stop(problems);
  }

  planned.seen.url = judged.pullRequest?.url;

  const writes = [
    ...remoteBranch.writes,
    ...planPullRequestWrites(plan, headOwner, judged.pullRequest),
  ];

  return { outcome: 'clear', writes, live: { ...target, repositoryUrl: live.repositoryUrl } };
});
