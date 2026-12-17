import { Effect } from 'effect';
import type { FileSystem } from 'effect';

import type { Git } from '../../git.ts';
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
import { describeReports } from './preview.ts';
import { makeSender } from './send.ts';
import type { CheckedWrite } from './targets.ts';
import { planWrites } from './writes.ts';
import type { PlannedWrites } from './writes.ts';

type PreviewResult = EnginePreviewResult<CheckedWrite>;

export type PublishResult = EnginePublishResult<CheckedWrite>;

const loadWrites = (plan: PublishPlan, document: JsonFile) =>
  readInput(() => planWrites(plan, parseBaseline(document.parse())));

const feedbackCommand: PublishCommand<PublishPlan, PlannedWrites, CheckedWrite, LivePullRequest> = {
  parsePlan,
  findRead: (plan) => ({ file: plan.document, name: 'the document' }),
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
  describeReports,
  findNotes: (_planned, { verificationFiles }, reports) =>
    verificationFiles === undefined
      ? []
      : describeVerificationNotes(confirmVerificationFiles(verificationFiles, reports)),
};

const checkWithoutDraftApproval: typeof checkPlan = (planned) => {
  if (planned.replies.length > 0 || planned.summaryComment !== undefined) {
    return Effect.succeed({
      outcome: 'stopped',
      problems: [
        {
          kind: 'needs-approval',
          text:
            'show the drafts to the owner and get explicit acceptance before using ' +
            '--approved-sha256',
        },
      ],
    });
  }

  return checkPlan(planned);
};

export const previewPublish = (
  planPath: string,
): Effect.Effect<PreviewResult, PublishError, Gh | Git | FileSystem.FileSystem> =>
  previewPlan(planPath, feedbackCommand);

export const publishFeedback = (
  planPath: string,
  digest: string,
  draftApproval: 'pending' | 'accepted',
): Effect.Effect<
  PublishResult,
  PublishError | PublishLockError | PublishReleaseError,
  Gh | Git | FileSystem.FileSystem | Lock
> => {
  const command =
    draftApproval === 'accepted'
      ? feedbackCommand
      : { ...feedbackCommand, preflight: checkWithoutDraftApproval };

  return publishPlan(planPath, digest, command);
};
