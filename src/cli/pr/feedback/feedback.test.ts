import { join } from 'node:path';

import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import {
  refuseGh,
  runCliEffect,
  unusedPaths,
  usage,
  withRefusingGit,
} from '../../../../tests/cliHarness.ts';
import { makeFeedbackGh } from '../../../../tests/feedbackGh.ts';
import type { FeedbackGitHub } from '../../../../tests/feedbackGh.ts';
import { logPathIn, readWithLogs } from '../../../../tests/feedbackLogs.ts';
import { actionsCheckRun } from '../../../../tests/feedbackResponse.ts';
import { GhCommandError } from '../../../core/pr/gh/gh.ts';
import type { RunGh } from '../../../core/pr/gh/gh.ts';

const runIn = (cliArguments: string[], runGh: RunGh, findFolder: (folder: string) => string) =>
  readWithLogs((temporaryFolder) =>
    runCliEffect(cliArguments, unusedPaths, {
      runGh,
      temporaryFolder: findFolder(temporaryFolder),
    }).pipe(withRefusingGit),
  ).pipe(
    Effect.map(({ value, logFolders, logFiles }) => ({ ...value, files: logFiles, logFolders })),
  );

const run = (cliArguments: string[], runGh = refuseGh) =>
  runIn(cliArguments, runGh, (temporaryFolder) => temporaryFolder);

const jobId = 146_144_666_842;

const failingPullRequest: FeedbackGitHub = {
  checks: [actionsCheckRun('Check', 'FAILURE')],
  logs: { [jobId]: 'Check\tTest\tAssertionError\n' },
};

const parseDocument = (text: string): unknown => JSON.parse(text);

describe('fyr pr feedback', () => {
  it.effect('prints the document as JSON, writes the full log and exits 0', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];
      const runGh = makeFeedbackGh(failingPullRequest, calls);

      const { logFolders, ...result } = yield* run(['pr', 'feedback', '30', '--json'], runGh);

      const lines = result.stdout.split('\n');

      expect({
        exitCode: result.exitCode,
        stderr: result.stderr,
        files: result.files,
        firstLines: lines.slice(0, 4),
        lastLines: lines.slice(-2),
        readsNumber: calls[0]?.includes('number=30'),
      }).toEqual({
        exitCode: 0,
        stderr: '',
        files: [{ path: logPathIn(logFolders, jobId), text: 'Check\tTest\tAssertionError\n' }],
        firstLines: ['{', '  "version": 2,', '  "pullRequest": {', '    "number": 30,'],
        lastLines: ['}', ''],
        readsNumber: true,
      });

      expect(parseDocument(result.stdout)).toMatchObject({
        threads: [],
        failingChecks: [
          {
            name: 'Check',
            log: {
              state: 'available',
              tail: 'Check\tTest\tAssertionError',
              isCut: false,
              path: logPathIn(logFolders, jobId),
            },
          },
        ],
      });
    }),
  );
});

describe('fyr pr feedback, when it cannot read', () => {
  it.effect('prints the message of gh and exits 2 when a gh call fails', () =>
    Effect.gen(function* () {
      const result = yield* run(['pr', 'feedback', '9999', '--json'], () => {
        throw new GhCommandError({
          message: 'gh: Could not resolve to a PullRequest with the number of 9999.',
          exitStatus: 1,
        });
      });

      expect(result).toEqual({
        exitCode: 2,
        stdout: '',
        stderr:
          'fyr: pr feedback stopped: gh: Could not resolve to a PullRequest with the number of 9999.\n',
        files: [],
        logFolders: [],
      });
    }),
  );

  it.effect('prints the message of the system and exits 2 when it cannot make the log folder', () =>
    Effect.gen(function* () {
      let missingFolder = '';

      const result = yield* runIn(
        ['pr', 'feedback', '30', '--json'],
        makeFeedbackGh(failingPullRequest),
        (temporaryFolder) => {
          missingFolder = join(temporaryFolder, 'missing');

          return missingFolder;
        },
      );

      const template = join(missingFolder, 'fyr-pr-feedback-XXXXXX');
      // The name of the folder ends with random characters.
      const stderr = result.stderr.replace(/fyr-pr-feedback-\w{6}'/u, "fyr-pr-feedback-XXXXXX'");

      expect({ ...result, stderr }).toEqual({
        exitCode: 2,
        stdout: '',
        stderr: `fyr: pr feedback stopped: ENOENT: no such file or directory, mkdtemp '${template}'\n`,
        files: [],
        logFolders: [],
      });
    }),
  );

  it.effect.each<[string[], string]>([
    [['30'], 'pr feedback needs --json'],
    [['--json'], 'pr feedback needs a pull request number'],
    [[], 'pr feedback needs a pull request number'],
    [['30', '--json', '31'], "unexpected argument '31' for pr feedback"],
    [['30', '--json', '--verbose'], "unknown option '--verbose' for pr feedback"],
    [['abc', '--json'], "'abc' is not a pull request number"],
    [['0', '--json'], "'0' is not a pull request number"],
  ])('rejects the arguments %j without running gh', ([feedbackArguments, problem]) =>
    Effect.gen(function* () {
      const result = yield* run(['pr', 'feedback', ...feedbackArguments]);

      expect(result).toEqual({
        exitCode: 2,
        stdout: '',
        stderr: `fyr: ${problem}\n${usage}`,
        files: [],
        logFolders: [],
      });
    }),
  );

  it.effect('takes --json before the pull request number too', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const result = yield* run(['pr', 'feedback', '--json', '30'], makeFeedbackGh({}, calls));

      expect({ exitCode: result.exitCode, readsNumber: calls[0]?.includes('number=30') }).toEqual({
        exitCode: 0,
        readsNumber: true,
      });
    }),
  );
});
