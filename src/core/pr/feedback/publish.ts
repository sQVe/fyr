import { Effect } from 'effect';
import type { FileSystem } from 'effect';

import type { Git } from '../../git.ts';
import type { Lock } from '../../lock.ts';
import { previewPlan, publishPlan, readInput, readNamedJsonFile } from '../../publish/publish.ts';
import type {
  PreviewResult as EnginePreviewResult,
  PublishCommand,
  PublishError,
  PublishLockError,
  PublishReleaseError,
  PublishResult as EnginePublishResult,
} from '../../publish/publish.ts';
import type { Gh } from '../gh/gh.ts';
import { parseBaseline } from './baseline.ts';
import type { LivePullRequest } from './live.ts';
import { parsePlan } from './plan.ts';
import type { PublishPlan } from './plan.ts';
import { checkPlan } from './preflight.ts';
import { describeProblems, describeReports } from './preview.ts';
import { makeSender } from './send.ts';
import type { CheckedWrite } from './targets.ts';
import { planWrites } from './writes.ts';
import type { PlannedWrites } from './writes.ts';

export type PreviewResult = EnginePreviewResult<CheckedWrite>;

export type PublishResult = EnginePublishResult<CheckedWrite>;

const loadWrites = Effect.fn('loadWrites')(function* (
  plan: PublishPlan,
): Effect.fn.Return<PlannedWrites, PublishError, FileSystem.FileSystem> {
  const file = yield* readNamedJsonFile(plan.document, 'the document');

  return yield* readInput(() => planWrites(plan, parseBaseline(file.parse())));
});

const feedbackCommand: PublishCommand<PublishPlan, PlannedWrites, CheckedWrite, LivePullRequest> = {
  parsePlan,
  loadWrites,
  findUrl: (writes) => writes.pullRequest.url,
  lockFolder: 'pr-feedback',
  findLock: ({ pullRequest }) => ({
    id: pullRequest.id,
    describeHolder: (holder) =>
      `process ${holder} already publishes feedback on ${pullRequest.url}`,
  }),
  preflight: checkPlan,
  makeSender,
  describeResult: (result) =>
    result.outcome === 'stopped' ? describeProblems(result.problems) : describeReports(result),
};

export const previewPublish = (
  planPath: string,
): Effect.Effect<PreviewResult, PublishError, Gh | Git | FileSystem.FileSystem> =>
  previewPlan(planPath, feedbackCommand);

export const publishFeedback = (
  planPath: string,
  digest: string,
): Effect.Effect<
  PublishResult,
  PublishError | PublishLockError | PublishReleaseError,
  Gh | Git | FileSystem.FileSystem | Lock
> => publishPlan(planPath, digest, feedbackCommand);
