import { Effect, FileSystem } from 'effect';

import type { Git } from '../../git.ts';
import { describePlatformError } from '../../platformError.ts';
import {
  drift,
  findState,
  makeBodyWriter,
  makePushWriter,
  readBack,
  readRemoteHead,
  recheckPushTarget,
  WriteNotSentError,
} from '../../publish/publish.ts';
import type { ReadError, StopProblem, WriteSender, WriteState } from '../../publish/publish.ts';
import { createPullRequest, setPullRequestDraft } from '../gh/gh.ts';
import type { Gh, HeadPullRequest, HeadPullRequests } from '../gh/gh.ts';
import { findApprovalProblem } from './approval.ts';
import { holdsRead, holdsText, judgePullRequest } from './judge.ts';
import { readLive } from './live.ts';
import type { PlannedPublish, PublishTarget } from './preflight.ts';
import type { CreateWrite, PublishWrite } from './writes.ts';

interface SendContext {
  planned: PlannedPublish;
  target: PublishTarget;
}

type Read<Value> = Effect.Effect<Value, ReadError, Gh | Git>;

type Writer = Pick<WriteSender, 'send' | 'confirm' | 'isUnsafeToRepeat'>;

type PullRequestWrite = Exclude<PublishWrite, { kind: 'push' }>;

const describeHead = ({ planned, target }: SendContext): string =>
  `${target.headRepository}:${planned.plan.branch}`;

const readPullRequests = ({ planned, target }: SendContext) =>
  readLive(planned.plan.branch, target.headRepository);

const findPullRequest = (live: HeadPullRequests, number: number): HeadPullRequest | undefined =>
  live.pullRequests.find((pullRequest) => pullRequest.number === number);

// The create of this plan shows as the one open pull request of the branch with its title.
const findCreated = (context: SendContext, live: HeadPullRequests): HeadPullRequest | undefined => {
  const { plan, seen } = context.planned;
  const titled = live.pullRequests.filter(({ title }) => title === plan.title);
  const [created, other] = titled;

  if (created === undefined || other !== undefined) {
    return undefined;
  }

  seen.url = created.url;

  return created;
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

const findApproval = (
  context: SendContext,
  live: HeadPullRequests,
  pullRequest: HeadPullRequest | undefined,
): Read<StopProblem | undefined> => {
  const { planned, target } = context;
  const { token, plan, files } = planned;

  if (token === undefined) {
    return Effect.undefined;
  }

  const { headRepository } = target;
  const request = { token, branch: plan.branch, headRepository, live, pullRequest };

  return findApprovalProblem(request).pipe(Effect.provideService(FileSystem.FileSystem, files));
};

// Reads everything that a write rests on again, and the grant last, so that it stays right before
// the write.
const recheck = Effect.fn('recheck')(function* (
  write: PublishWrite,
  context: SendContext,
): Effect.fn.Return<WriteState | StopProblem, ReadError, Gh | Git> {
  const live = yield* readPullRequests(context);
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

  return (yield* findApproval(context, live, judged.pullRequest)) ?? state;
});

const readCreateTarget = (context: SendContext): Read<WriteState | StopProblem> =>
  Effect.map(readPullRequests(context), (live) => {
    if (findCreated(context, live) !== undefined) {
      return 'already';
    }

    return live.pullRequests.length === 0
      ? 'planned'
      : drift(`another pull request is open for ${describeHead(context)}`);
  });

// Reads the target of one write alone, which settles a write after a failed call.
const readTarget = (write: PublishWrite, context: SendContext): Read<WriteState | StopProblem> => {
  if (write.kind === 'push') {
    return recheckPushTarget(context.target.push, 'the plan');
  }

  if (write.kind === 'create') {
    return readCreateTarget(context);
  }

  return Effect.map(readPullRequests(context), (live) => {
    const pullRequest = findPullRequest(live, write.number);
    const gone = drift(`#${write.number} is no longer open`);

    if (pullRequest === undefined) {
      return gone;
    }

    const state = findWriteState(write, context, pullRequest);
    const isKnown = write.kind === 'draft' || holdsRead(context.planned.plan, pullRequest);

    return state === 'already' || isKnown
      ? state
      : drift(`the title or body of #${write.number} changed since the read`);
  });
};

// Reads the pull requests of the branch until `shows` holds for them.
const confirmShown = (
  context: SendContext,
  shows: (live: HeadPullRequests) => boolean,
  reason: string,
) => readBack(Effect.map(readPullRequests(context), (live) => (shows(live) ? undefined : reason)));

// gh reads the body from a file, which only has to last for the call.
const sendCreate = (write: CreateWrite, { planned, target }: SendContext) =>
  Effect.gen(function* () {
    const { files } = planned;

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

// A create that GitHub applies after a lost answer would be opened twice by a second run. Sending
// any other write again changes nothing.
const makeWriter = (write: PublishWrite, context: SendContext): Writer => {
  if (write.kind === 'push') {
    return makePush(context);
  }

  if (write.kind === 'create') {
    const confirm = confirmShown(
      context,
      (live) => findCreated(context, live) !== undefined,
      `no single open pull request of ${describeHead(context)} with the planned title shows`,
    );

    return { send: sendCreate(write, context), confirm, isUnsafeToRepeat: true };
  }

  const { number } = write;

  if (write.kind === 'edit') {
    const confirm = confirmShown(
      context,
      (live) => findWriteState(write, context, findPullRequest(live, number)) === 'already',
      `#${number} does not show the planned title and body`,
    );

    return { ...makeBodyWriter(write.id, write.body, write.title), confirm };
  }

  const confirm = confirmShown(
    context,
    (live) => findPullRequest(live, number)?.isDraft === write.isDraft,
    `#${number} does not show the planned draft status`,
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
