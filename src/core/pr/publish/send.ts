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
import {
  createPullRequest,
  isRefusedAsExisting,
  setPullRequestDraft,
  updatePullRequestText,
} from '../gh/gh.ts';
import type { Gh, HeadPullRequest, HeadPullRequests } from '../gh/gh.ts';
import { findApproval } from './approval.ts';
import { findRepositoryProblem, holdsWanted, judgePullRequest } from './judge.ts';
import { readLive } from './live.ts';
import type { PublishPlan } from './plan.ts';
import type { PlannedPublish, PublishTarget } from './preflight.ts';
import { holdsEdit, holdsReadParts } from './writes.ts';
import type { CreateWrite, DraftWrite, EditWrite, PublishWrite } from './writes.ts';

interface SendContext {
  planned: PlannedPublish;
  target: PublishTarget;
}

type Read<Value> = Effect.Effect<Value, ReadError, Gh | Git>;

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

// Whether the create of this plan shows. The URL of its pull request is kept for the output of this
// run, whether this run created it or not.
const keepCreated = (context: SendContext, live: HeadPullRequests): boolean => {
  const created = findCreated(context.planned.plan, live);

  if (created === undefined) {
    return false;
  }

  context.target.url = created.url;

  return true;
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
  write: EditWrite | DraftWrite,
  pullRequest: HeadPullRequest | undefined,
): WriteState => {
  if (write.kind === 'edit') {
    return findState(pullRequest !== undefined && holdsEdit(write, pullRequest));
  }

  return findState(pullRequest?.isDraft === write.isDraft);
};

const findCreateTarget = (context: SendContext, live: HeadPullRequests): WriteState =>
  findState(keepCreated(context, live));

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

    const found =
      write.kind === 'create'
        ? findCreateTarget(context, live)
        : findWriteState(write, judged.pullRequest);

    state = remoteProblem ?? found;
  }

  if (state !== 'planned') {
    return state;
  }

  const { token, plan } = context.planned;
  const { headRepository } = context.target;
  const { pullRequest } = judged;
  const sentPush = write.kind === 'push' ? write : undefined;
  const request = { branch: plan.branch, headRepository, live, pullRequest, push: sentPush };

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

  const state = findWriteState(write, pullRequest);

  const isKnown =
    write.kind === 'draft' || holdsReadParts(context.planned.plan, write, pullRequest);

  return state === 'already' || isKnown
    ? state
    : drift(`the title or body of #${write.number} changed since the read`);
};

// Reads the target of one write alone, which settles a write after a failed call. A create is unsafe
// to repeat, so a pull request that does not show it settles nothing.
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

// Reads until the created pull request shows.
const confirmCreate = (context: SendContext) => {
  const head = describeHead(context);
  const reason = `no single open pull request of ${head} with every planned value shows`;

  return confirmRead(context, (live) => (keepCreated(context, live) ? undefined : reason));
};

// gh reads a body from a file, which only has to last for the call.
const writeBodyFile = (body: string) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;

    return yield* files.makeTempFileScoped({ prefix: 'fyr-pr-body-' }).pipe(
      Effect.tap((path) => files.writeFileString(path, body)),
      Effect.mapError(
        (error) =>
          new WriteNotSentError({ message: describePlatformError(error), stop: 'failed-call' }),
      ),
    );
  });

const sendCreate = (write: CreateWrite, { target }: SendContext) =>
  Effect.gen(function* () {
    const bodyPath = yield* writeBodyFile(write.body);
    const { title, base, head, isDraft } = write;
    const { repositoryUrl } = target;

    const create = createPullRequest({ repositoryUrl, title, base, head, bodyPath, isDraft });

    // The pull request that gh found opened since the recheck, so the plan no longer holds.
    yield* create.pipe(
      Effect.catchIf(
        (error) => isRefusedAsExisting(error, write),
        ({ message }) => Effect.fail(new WriteNotSentError({ message, stop: 'drift' })),
      ),
    );
  }).pipe(Effect.scoped);

const makePush = (context: SendContext): Writer => {
  const { push } = context.target;
  const headName = `the head of ${push.branch} on the remote`;

  return makePushWriter(push, readRemoteHead(push.url, push.branch), headName);
};

// Only a changed part goes out, so an edit never overwrites the part that the plan left alone.
const findEditText = (write: EditWrite) =>
  Effect.gen(function* () {
    const { title, body, isTitleChanged, isBodyChanged } = write;

    if (!isBodyChanged) {
      return { title };
    }

    const bodyPath = yield* writeBodyFile(body);

    return isTitleChanged ? { title, bodyPath } : { bodyPath };
  });

const sendEdit = (write: EditWrite) =>
  findEditText(write).pipe(
    Effect.flatMap((text) => updatePullRequestText(write.id, text)),
    Effect.scoped,
  );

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
      findWriteState(write, findPullRequest(live, number)) === 'already'
        ? undefined
        : `#${number} does not show the sent edit`,
    );

    return { send: sendEdit(write), confirm, isUnsafeToRepeat: false };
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
