import { Console, Effect } from 'effect';
import type { FileSystem } from 'effect';

import type { Git } from '../../../core/git.ts';
import type { Lock } from '../../../core/lock.ts';
import type { Gh } from '../../../core/pr/gh/gh.ts';
import {
  describePreview,
  describeReports,
  hideCredentials,
  previewPublish,
  publishPullRequest,
} from '../../../core/pr/publish/publish.ts';
import { makeDigestChoice } from '../../digest.ts';
import { readRequired } from '../../options.ts';
import type { Command } from '../../options.ts';
import type { CliEffects } from '../pr.ts';
import { isRepositoryOverridden } from '../repositoryOverride.ts';
import { endWith, explain, runDryRun, runPublish } from './run.ts';

const refuseToRun = (line: Effect.Effect<unknown>): Effect.Effect<number> =>
  explain(line).pipe(Effect.andThen(endWith('could-not-run')));

const publishOutput = {
  command: 'publish',
  describePreview,
  describeReports,
  redact: hideCredentials,
};

export const prPublishCommand: Command<
  Pick<CliEffects, 'ghRepository'>,
  Gh | Git | FileSystem.FileSystem | Lock
> = {
  spec: {
    name: 'pr publish',
    positionals: [{ name: '<plan>', missing: 'pr publish needs a plan file' }],
    options: [
      {
        name: '--token',
        value: '<token>',
        missingValue: '--token needs a value',
        check: (token) => (token === '' ? '--token needs a value' : undefined),
      },
      makeDigestChoice('pr publish', '--sha256 needs the digest that --dry-run printed'),
    ],
    notes: ['exits 5 when the outcome of a write is unknown'],
  },
  // `--sha256` names the plan file that a dry run printed. Without it the run is a dry run.
  run: ({ positionals: [planText], values }, { ghRepository }) => {
    if (isRepositoryOverridden(ghRepository)) {
      return refuseToRun(
        Console.error(
          'fyr: pr publish reads the local repository, so it cannot run when GH_REPO is set',
        ),
      );
    }

    const planPath = readRequired(planText, '<plan>');
    const digest = values.get('--sha256');
    const token = values.get('--token');

    return digest === undefined
      ? runDryRun(publishOutput, previewPublish(planPath, token))
      : runPublish(publishOutput, publishPullRequest(planPath, digest, token));
  },
  redactProblem: hideCredentials,
  endProblem: (report) => refuseToRun(report),
};
