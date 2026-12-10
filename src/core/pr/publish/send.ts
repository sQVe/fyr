import { Effect, FileSystem } from 'effect';

import type { Git } from '../../git.ts';
import { describePlatformError } from '../../platformError.ts';
import {
  drift,
  findState,
  makePushWriter,
  readBack,
  readRemoteHead,
  recheckPushTarget,
  WriteNotSentError,
} from '../../publish/publish.ts';
import type {
  PublishServices,
  ReadError,
  StopProblem,
  Writer,
  WriteSender,
  WriteState,
} from '../../publish/publish.ts';
import { createPullRequest, setPullRequestDraft, updatePullRequestText } from '../gh/gh.ts';
import type { Gh, HeadPullRequest, HeadPullRequests, PullRequestText } from '../gh/gh.ts';
import { findApproval } from './approval.ts';
import {
  findRepositoryProblem,
  holdsRead,
  holdsText,
  holdsWanted,
  judgePullRequest,
} from './judge.ts';
import { readLive } from './live.ts';
import type { PublishPlan } from './plan.ts';
import type { PlannedPublish, PublishTarget } from './preflight.ts';
import type { CreateWrite, DraftWrite, EditWrite, PublishWrite } from './writes.ts';

interface SendContext {
  planned: PlannedPublish;
  target: PublishTarget;
}

type Read<Value> = Effect.Effect<Value, ReadError, Gh | Git>;

type PullRequestWrite = Exclude<PublishWrite, { kind: 'push' }>;

const describeHead = ({ planned, target }: SendContext): string =>
  `${target.headRepository}:${planned.plan.branch}`;

const readPullRequests = ({ planned, target }: SendContext) =>
  readLive(planned.plan.branch, target.headRepository);

const findPullRequest = (live: HeadPullRequests, number: number): HeadPullRequest | undefined =>
  live.pullRequests.find((pullRequest) => pullRequest.number === number);

// The create of this plan shows as the one open pull request of the branch with every wanted value.
const findCreated = (plan: PublishPlan, live: HeadPullRequests): HeadPullRequest | undefined => {
  const matching = live.pullRequests.filter((pullRequest) => holdsWanted(plan, pullRequest));
  const [created, other] = matching;

  return other === undefined ? created : undefined;
};

// A pull request is written only while the remote branch holds the head that the plan publishes.
const checkRemoteAtHead = (context: SendContext): Read<StopProblem | undefined> => {
  const { push } = context.target;

  return Effect.map(recheckPushTarget(push, 'the plan'), (state) => {
    if (typeof state !== 'string') {
      return state;
    }

    return state === 'already'
      ? undefined
      : drift(`the head of ${push.branch} is no longer ${push.sha}`);
  });
};

const findWriteState = (
  write: PullRequestWrite,
  context: SendContext,
  pullRequest: HeadPullRequest | undefined,
): WriteState => {
  if (write.kind === 'create') {
    return findState(pullRequest !== undefined);
  }

  if (write.kind === 'edit') {
    return findState(pullRequest !== undefined && holdsText(context.planned.plan, pullRequest));
  }

  return findState(pullRequest?.isDraft === write.isDraft);
};

// Reads everything that a write rests on again, and the grant last, so that it stays right before
// the write.
const recheck = Effect.fn('recheck')(function* (
  write: PublishWrite,
  context: SendContext,
): Effect.fn.Return<WriteState | StopProblem, ReadError, PublishServices> {
  const live = yield* readPullRequests(context);
  const repositoryProblem = findRepositoryProblem(context.planned.plan, live);

  if (repositoryProblem !== undefined) {
    return repositoryProblem;
  }

  const judged = judgePullRequest(context.planned.plan, live.pullRequests, describeHead(context));
  const [problem] = judged.problems;

  if (problem !== undefined) {
    return problem;
  }

  let state: WriteState | StopProblem;

  if (write.kind === 'push') {
    state = yield* recheckPushTarget(context.target.push, 'the plan');
  } else {
    const remoteProblem = yield* checkRemoteAtHead(context);

    state = remoteProblem ?? findWriteState(write, context, judged.pullRequest);
  }

  if (state !== 'planned') {
    return state;
  }

  const { token, plan } = context.planned;
  const { headRepository } = context.target;
  const request = { branch: plan.branch, headRepository, live, pullRequest: judged.pullRequest };

  return (yield* findApproval(token, request)) ?? state;
});

const findEditTarget = (
  write: EditWrite | DraftWrite,
  context: SendContext,
  live: HeadPullRequests,
): WriteState | StopProblem => {
  const pullRequest = findPullRequest(live, write.number);

  if (pullRequest === undefined) {
    return drift(`#${write.number} is no longer open`);
  }

  const state = findWriteState(write, context, pullRequest);
  const isKnown = write.kind === 'draft' || holdsRead(context.planned.plan, pullRequest);

  return state === 'already' || isKnown
    ? state
    : drift(`the title or body of #${write.number} changed since the read`);
};

// A create is unsafe to repeat, so a pull request that does not show it settles nothing.
const findCreateTarget = (context: SendContext, live: HeadPullRequests): WriteState =>
  findState(findCreated(context.planned.plan, live) !== undefined);

// Reads the target of one write alone, which settles a write after a failed call.
const readTarget = (write: PublishWrite, context: SendContext): Read<WriteState | StopProblem> => {
  if (write.kind === 'push') {
    return recheckPushTarget(context.target.push, 'the plan');
  }

  return Effect.map(readPullRequests(context), (live) => {
    const repositoryProblem = findRepositoryProblem(context.planned.plan, live);

    if (repositoryProblem !== undefined) {
      return repositoryProblem;
    }

    return write.kind === 'create'
      ? findCreateTarget(context, live)
      : findEditTarget(write, context, live);
  });
};

// Reads the pull requests of the branch until `findProblem` finds none in them.
const confirmRead = (
  context: SendContext,
  findProblem: (live: HeadPullRequests) => string | undefined,
) =>
  readBack(
    Effect.map(
      readPullRequests(context),
      (live) => findRepositoryProblem(context.planned.plan, live)?.text ?? findProblem(live),
    ),
  );

// Reads until the created pull request shows, and keeps its URL in the target of this run.
const confirmCreate = (context: SendContext) => {
  const head = describeHead(context);
  const reason = `no single open pull request of ${head} with every planned value shows`;

  return confirmRead(context, (live) => {
    const created = findCreated(context.planned.plan, live);

    if (created === undefined) {
      return reason;
    }

    context.target.url = created.url;

    return undefined;
  });
};

// gh reads the body from a file, which only has to last for the call.
const sendCreate = (write: CreateWrite, { target }: SendContext) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;

    const bodyPath = yield* files.makeTempFileScoped({ prefix: 'fyr-pr-body-' }).pipe(
      Effect.tap((path) => files.writeFileString(path, write.body)),
      Effect.mapError(
        (error) =>
          new WriteNotSentError({ message: describePlatformError(error), stop: 'failed-call' }),
      ),
    );

    const { title, base, head, isDraft } = write;
    const { repositoryUrl } = target;

    yield* createPullRequest({ repositoryUrl, title, base, head, bodyPath, isDraft });
  }).pipe(Effect.scoped);

const makePush = (context: SendContext): Writer => {
  const { push } = context.target;
  const headName = `the head of ${push.branch} on the remote`;

  return makePushWriter(push, readRemoteHead(push.url, push.branch), headName);
};

// Only a changed part goes out, so an edit never overwrites the part that the plan left alone.
const findEditText = (write: EditWrite): PullRequestText => {
  const { title, body, isTitleChanged, isBodyChanged } = write;

  if (!isTitleChanged) {
    return { body };
  }

  return isBodyChanged ? { title, body } : { title };
};

// A create that GitHub applies after a lost answer would be opened twice by a second run. Sending
// any other write again changes nothing.
const makeWriter = (write: PublishWrite, context: SendContext): Writer => {
  if (write.kind === 'push') {
    return makePush(context);
  }

  if (write.kind === 'create') {
    const send = sendCreate(write, context);

    return { send, confirm: confirmCreate(context), isUnsafeToRepeat: true };
  }

  const { number } = write;

  if (write.kind === 'edit') {
    const confirm = confirmRead(context, (live) =>
      findWriteState(write, context, findPullRequest(live, number)) === 'already'
        ? undefined
        : `#${number} does not show the planned title and body`,
    );

    const send = updatePullRequestText(write.id, findEditText(write));

    return { send, confirm, isUnsafeToRepeat: false };
  }

  const confirm = confirmRead(context, (live) =>
    findPullRequest(live, number)?.isDraft === write.isDraft
      ? undefined
      : `#${number} does not show the planned draft status`,
  );

  const send = setPullRequestDraft(context.target.repositoryUrl, number, write.isDraft);

  return { send, confirm, isUnsafeToRepeat: false };
};

export const makeSender = (planned: PlannedPublish, target: PublishTarget) => {
  const context = { planned, target };

  return (write: PublishWrite): WriteSender => ({
    ...makeWriter(write, context),
    recheck: recheck(write, context),
    readTarget: readTarget(write, context),
  });
};
