import { Effect } from 'effect';

import type { Git, GitCommandError } from '../../git.ts';
import {
  checkPushCommit,
  drift,
  makeLeasedPush,
  readVerificationFiles,
  recheckPushTarget,
  unknownVerificationFiles,
} from '../../publish/publish.ts';
import type {
  CheckedPush,
  Drift,
  PlannedPush,
  Preflight,
  PublishServices,
  ReadError,
  StopProblem,
  VerificationFilesResult,
} from '../../publish/publish.ts';
import { readBranchHead } from '../gh/gh.ts';
import type { Gh, GhCommandError, GhResponseError, Repository } from '../gh/gh.ts';
import { checkParent, compareWithApproved } from '../parent/parent.ts';
import type { ParsedPushUrls } from '../parent/parent.ts';
import { findApproval } from './approval.ts';
import { judgePullRequest } from './judge.ts';
import { readLive } from './live.ts';
import type { PublishPlan } from './plan.ts';
import type { SavedParent } from './savedParent.ts';
import { planPullRequestWrites } from './writes.ts';
import type { PublishWrite } from './writes.ts';

export interface PlannedPublish {
  plan: PublishPlan;
  saved: SavedParent;
  // The token of the grant that the writes go out under, if any.
  token: string | undefined;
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
  // The URL of the pull request: the one that the preflight read, or the one that a later read of
  // the same run shows for its create.
  url: string | undefined;
  verificationFiles: VerificationFilesResult;
}

type Check = Preflight<PublishWrite, PublishTarget>;

interface PushCheck {
  // Without a lease that differs from the head, the plan has no push to send.
  writes: CheckedPush[];
  problems: StopProblem[];
}

const failedBaseRead = (base: string, message: string) =>
  Effect.succeed(unknownVerificationFiles(`could not read ${base} on GitHub: ${message}`));

const stop = (problems: StopProblem[]): Check => ({ outcome: 'stopped', problems });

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

const findTarget = (
  plan: PublishPlan,
  remote: string,
  { raw: urls = [], repositories }: ParsedPushUrls,
): PushTarget | StopProblem => {
  const [url, otherUrl] = urls;
  const [repository] = repositories;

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
};

// Reads again what `fyr pr parent --sha256` checks, so a parent, stack or remote that changed since
// the saved output stops the publish. The push takes its URL from this same read, so it goes to the
// URL that the digest covers.
const checkLiveParent = Effect.fn('checkLiveParent')(function* (
  plan: PublishPlan,
  digest: string,
  savedRemote: string,
): Effect.fn.Return<
  PushTarget | StopProblem[],
  GhCommandError | GhResponseError | GitCommandError,
  Gh | Git
> {
  const result = yield* checkParent(plan.branch, plan.base);

  if (result.outcome === 'noStackTools') {
    return [drift(result.problem)];
  }

  const target = findTarget(plan, result.report.remote ?? savedRemote, result.pushUrls);

  if ('kind' in target) {
    return [target];
  }

  const problems = compareWithApproved(result.report, digest).problems.map(drift);

  return problems.length > 0 ? problems : target;
});

const checkRemoteBranch = Effect.fn('checkRemoteBranch')(function* (
  plan: PublishPlan,
  push: PlannedPush,
): Effect.fn.Return<PushCheck, ReadError, Git> {
  const state = yield* recheckPushTarget(push, 'the plan');

  if (typeof state !== 'string') {
    return { writes: [], problems: [state] };
  }

  const checked = yield* checkPushCommit(push, state, 'the plan', 'plan.head');
  const writes = plan.lease === plan.head ? [] : [checked];

  return { writes, problems: [] };
});

// `plan.repository` holds one `/`, between the owner and the name.
const splitRepository = ({ repository }: PublishPlan): Repository => {
  const slash = repository.indexOf('/');

  return { owner: repository.slice(0, slash), name: repository.slice(slash + 1) };
};

// The files only inform the reviewer, so a read of the base that fails never stops the publish.
// The read names the repository and host that `readLive` checked, since gh can switch both between
// two calls.
const checkVerificationFiles = (plan: PublishPlan, repositoryUrl: string, base: string) =>
  readBranchHead(new URL(repositoryUrl).host, splitRepository(plan), base).pipe(
    Effect.flatMap((baseHead) => readVerificationFiles({ base, baseHead, head: plan.head })),
    Effect.catchTags({
      GhCommandError: ({ message }) => failedBaseRead(base, message),
      GhResponseError: ({ message }) => failedBaseRead(base, message),
    }),
  );

// Checks every target of the plan before anything is written. A target must hold what the plan read,
// or what its write leaves.
export const checkPublish = Effect.fn('checkPublish')(function* (
  planned: PlannedPublish,
): Effect.fn.Return<Check, ReadError, PublishServices> {
  const { plan, saved } = planned;
  const savedProblems = checkSavedParent(plan, saved);

  if (savedProblems.length > 0) {
    return stop(savedProblems);
  }

  if (saved.remote === null) {
    return stop([{ kind: 'refused', text: 'the parent output names no push remote' }]);
  }

  const target = yield* checkLiveParent(plan, saved.digest, saved.remote);

  if (Array.isArray(target)) {
    return stop(target);
  }

  const { headRepository, headOwner, push } = target;
  const live = yield* readLive(plan, headRepository);

  if ('kind' in live) {
    return stop([live]);
  }

  const head = `${headRepository}:${plan.branch}`;
  const judged = judgePullRequest(plan, live.pullRequests, head);
  const remoteBranch = yield* checkRemoteBranch(plan, push);
  const { pullRequest } = judged;
  // A push that is in place already is never sent, so it needs no approval.
  const plannedPush = remoteBranch.writes.find((write) => write.state === 'planned');
  const request = { branch: plan.branch, headRepository, live, pullRequest, push: plannedPush };
  const approvalProblem = yield* findApproval(planned.token, request);
  const approvalProblems = approvalProblem === undefined ? [] : [approvalProblem];
  const problems = [...judged.problems, ...remoteBranch.problems, ...approvalProblems];

  if (problems.length > 0) {
    return stop(problems);
  }

  const writes = [...remoteBranch.writes, ...planPullRequestWrites(plan, headOwner, pullRequest)];

  // An open pull request can target another base than the plan names.
  const base = pullRequest?.baseRefName ?? plan.base;
  const { repositoryUrl } = live;
  const verificationFiles = yield* checkVerificationFiles(plan, repositoryUrl, base);
  const publishTarget = { ...target, repositoryUrl, url: pullRequest?.url, verificationFiles };

  return { outcome: 'clear', writes, live: publishTarget };
});
