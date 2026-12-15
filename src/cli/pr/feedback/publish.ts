import type { FileSystem } from 'effect';

import type { Git } from '../../../core/git.ts';
import type { Lock } from '../../../core/lock.ts';
import {
  describePreview,
  describeReports,
  previewPublish,
  publishFeedback,
} from '../../../core/pr/feedback/feedback.ts';
import type { Gh } from '../../../core/pr/gh/gh.ts';
import { hideCredentials } from '../../../core/publish/publish.ts';
import { makeDigestOption } from '../../digest.ts';
import { readRequired } from '../../options.ts';
import type { Command } from '../../options.ts';
import { makeProblemReporter, runDryRun, runPublish } from '../publish/run.ts';

type PublishServices = Gh | Git | FileSystem.FileSystem;

const feedbackOutput = {
  command: 'feedback publish',
  describePreview,
  describeReports,
  redact: hideCredentials,
};

const publishModes = '--dry-run, --sha256 <digest> or --approved-sha256 <digest>';

export const prFeedbackPublishCommand: Command<unknown, PublishServices | Lock> = {
  spec: {
    name: 'pr feedback publish',
    positionals: [{ name: '<plan>', missing: 'pr feedback publish needs a plan file' }],
    options: [
      {
        oneOf: [
          { name: '--dry-run' },
          makeDigestOption('--sha256', '--sha256 needs the digest that --dry-run printed'),
          makeDigestOption(
            '--approved-sha256',
            '--approved-sha256 needs the digest of the plan whose drafts the owner accepted',
          ),
        ],
        missing: `pr feedback publish needs one of ${publishModes}`,
        conflict: () => `pr feedback publish takes only one of ${publishModes}`,
      },
    ],
    notes: [
      'use --approved-sha256 after the owner accepts the drafts',
      'exits 5 when the outcome of a write is unknown',
    ],
  },
  run: ({ positionals: [planText], values }) => {
    const planPath = readRequired(planText, '<plan>');
    const approvedDigest = values.get('--approved-sha256');
    const digest = values.get('--sha256');

    if (approvedDigest !== undefined) {
      return runPublish(feedbackOutput, publishFeedback(planPath, approvedDigest, 'accepted'));
    }

    return digest === undefined
      ? runDryRun(feedbackOutput, previewPublish(planPath))
      : runPublish(feedbackOutput, publishFeedback(planPath, digest, 'pending'));
  },
  reportProblem: makeProblemReporter(feedbackOutput),
};
