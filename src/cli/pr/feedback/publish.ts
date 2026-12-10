import { Effect } from 'effect';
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
import { makeDigestChoice } from '../../digest.ts';
import { readRequired } from '../../options.ts';
import type { Command } from '../../options.ts';
import { endWith, explain, runDryRun, runPublish } from '../publish/run.ts';

type PublishServices = Gh | Git | FileSystem.FileSystem;

const feedbackOutput = {
  command: 'feedback publish',
  describePreview,
  describeReports,
  redact: (text: string) => text,
};

export const prFeedbackPublishCommand: Command<unknown, PublishServices | Lock> = {
  spec: {
    name: 'pr feedback publish',
    positionals: [{ name: '<plan>', missing: 'pr feedback publish needs a plan file' }],
    options: [
      makeDigestChoice('pr feedback publish', '--sha256 needs the digest that --dry-run printed'),
    ],
    notes: ['exits 5 when the outcome of a write is unknown'],
  },
  // `--sha256` names the plan file that a dry run printed. Without it the run is a dry run.
  run: ({ positionals: [planText], values }) => {
    const planPath = readRequired(planText, '<plan>');
    const digest = values.get('--sha256');

    return digest === undefined
      ? runDryRun(feedbackOutput, previewPublish(planPath))
      : runPublish(feedbackOutput, publishFeedback(planPath, digest));
  },
  endProblem: (report) => explain(report).pipe(Effect.andThen(endWith('could-not-run'))),
};
