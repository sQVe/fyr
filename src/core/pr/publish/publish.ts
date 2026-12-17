import { Effect } from 'effect';

import { sha256Of } from '../../digest.ts';
import type { Lock } from '../../lock.ts';
import {
  confirmVerificationFiles,
  describeVerificationNotes,
  previewPlan,
  publishPlan,
  readInput,
} from '../../publish/publish.ts';
import type {
  JsonFile,
  PreviewResult,
  PublishCommand,
  PublishError,
  PublishLockError,
  PublishReleaseError,
  PublishResult,
  PublishServices,
} from '../../publish/publish.ts';
import { checkBranchNames, parsePlan } from './plan.ts';
import type { PublishPlan } from './plan.ts';
import { checkPublish } from './preflight.ts';
import type { PlannedPublish, PublishTarget } from './preflight.ts';
import { describeReports } from './preview.ts';
import { parseSavedParent } from './savedParent.ts';
import { makeSender } from './send.ts';
import type { PublishWrite } from './writes.ts';

type Command = PublishCommand<PublishPlan, PlannedPublish, PublishWrite, PublishTarget>;

export { describePreview, describeReports } from './preview.ts';

// With a token, each write must be covered by the grant it names.
const makeCommand = (token: string | undefined): Command => ({
  parsePlan,
  findRead: (plan) => ({ file: plan.parent, name: 'the parent output' }),
  loadWrites: (plan: PublishPlan, parent: JsonFile) =>
    Effect.andThen(
      checkBranchNames(plan),
      readInput(() => ({ plan, saved: parseSavedParent(parent.parse()), token })),
    ),
  findUrl: (_planned, target) => target.url,
  findRepository: ({ plan }) => plan.repository,
  findNotes: (_planned, target, reports) =>
    describeVerificationNotes(confirmVerificationFiles(target.verificationFiles, reports)),
  lockFolder: 'pr-publish',
  // A create has no pull request ID yet, so the branch names the lock. A branch name can hold `/`.
  findLock: ({ plan }) => ({
    id: sha256Of(plan.branch),
    describeHolder: (holder) => `process ${holder} already publishes ${plan.branch}`,
  }),
  preflight: checkPublish,
  makeSender,
  describeReports,
});

export const previewPublish = (
  planPath: string,
  token: string | undefined,
): Effect.Effect<PreviewResult<PublishWrite>, PublishError, PublishServices> =>
  previewPlan(planPath, makeCommand(token));

export const publishPullRequest = (
  planPath: string,
  digest: string,
  token: string | undefined,
): Effect.Effect<
  PublishResult<PublishWrite>,
  PublishError | PublishLockError | PublishReleaseError,
  PublishServices | Lock
> => publishPlan(planPath, digest, makeCommand(token));
