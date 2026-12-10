import { createHash } from 'node:crypto';

import { Effect, FileSystem } from 'effect';

import type { Git } from '../../git.ts';
import type { Lock } from '../../lock.ts';
import { previewPlan, publishPlan, readInput } from '../../publish/publish.ts';
import type {
  JsonFile,
  PreviewResult,
  PublishCommand,
  PublishError,
  PublishLockError,
  PublishReleaseError,
  PublishResult,
  SendResult,
} from '../../publish/publish.ts';
import type { Gh } from '../gh/gh.ts';
import { parsePlan } from './plan.ts';
import type { PublishPlan } from './plan.ts';
import { checkPublish } from './preflight.ts';
import type { PlannedPublish, PublishTarget } from './preflight.ts';
import { describePreview, describeReports } from './preview.ts';
import { parseSavedParent } from './savedParent.ts';
import { makeSender } from './send.ts';
import type { PublishWrite } from './writes.ts';

type Command = PublishCommand<PublishPlan, PlannedPublish, PublishWrite, PublishTarget>;

export interface PullRequestPublish {
  preview: Effect.Effect<
    PreviewResult<PublishWrite>,
    PublishError,
    Gh | Git | FileSystem.FileSystem
  >;
  publish: (
    digest: string,
  ) => Effect.Effect<
    PublishResult<PublishWrite>,
    PublishError | PublishLockError | PublishReleaseError,
    Gh | Git | FileSystem.FileSystem | Lock
  >;
  describePreview: typeof describePreview;
  describeReports: (result: SendResult<PublishWrite>) => string;
}

const makeCommand = (token: string | undefined, seen: PlannedPublish['seen']): Command => ({
  parsePlan,
  findRead: (plan) => ({ file: plan.parent, name: 'the parent output' }),
  loadWrites: (plan: PublishPlan, parent: JsonFile) =>
    Effect.flatMap(Effect.service(FileSystem.FileSystem), (files) =>
      readInput(() => ({ plan, saved: parseSavedParent(parent.parse()), token, files, seen })),
    ),
  findUrl: () => seen.url ?? 'none yet',
  lockFolder: 'pr-publish',
  // A create has no pull request ID yet, so the branch names the lock. A branch name can hold `/`.
  findLock: ({ plan }) => ({
    id: createHash('sha256').update(plan.branch).digest('hex'),
    describeHolder: (holder) => `process ${holder} already publishes ${plan.branch}`,
  }),
  preflight: checkPublish,
  makeSender,
  describeReports: (result) => describeReports(result, seen.url),
});

// One run of `fyr pr publish`. With a token, each write must be covered by the grant it names. The
// reports name the pull request that this run read, so each run needs its own value.
export const preparePublish = (planPath: string, token: string | undefined): PullRequestPublish => {
  const command = makeCommand(token, { url: undefined });

  return {
    preview: previewPlan(planPath, command),
    publish: (digest) => publishPlan(planPath, digest, command),
    describePreview,
    describeReports: command.describeReports,
  };
};
