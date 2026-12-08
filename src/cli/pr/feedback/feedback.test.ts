import { describe, expect, test } from 'vitest';

import { refuseGh, runCliWith, unusedPaths, usage } from '../../../../tests/cliHarness.ts';
import { makeFeedbackGh } from '../../../../tests/feedbackGh.ts';
import type { FeedbackGitHub } from '../../../../tests/feedbackGh.ts';
import { actionsCheckRun } from '../../../../tests/feedbackResponse.ts';
import { storeFiles } from '../../../../tests/storeFiles.ts';
import { GhCommandError } from '../../../core/pr/gh/gh.ts';

interface WrittenFile {
  path: unknown;
  text: unknown;
}

const run = (cliArguments: string[], runGh = refuseGh) => {
  const files: WrittenFile[] = [];

  const result = runCliWith(cliArguments, unusedPaths, {
    runGh,
    makeLogFolder: () => '/logs',
    files: {
      ...storeFiles,
      writeFileSync: (path, text) => {
        files.push({ path, text });
      },
    },
  });

  return { ...result, files };
};

const jobId = 146_144_666_842;

const failingPullRequest: FeedbackGitHub = {
  checks: [actionsCheckRun('Check', 'FAILURE')],
  logs: { [jobId]: 'Check\tTest\tAssertionError\n' },
};

const parseDocument = (text: string): unknown => JSON.parse(text);

describe('fyr pr feedback', () => {
  test('prints the document as JSON, writes the full log and exits 0', () => {
    const calls: string[][] = [];
    const runGh = makeFeedbackGh(failingPullRequest, calls);

    const result = run(['pr', 'feedback', '30', '--json'], runGh);

    const lines = result.stdout.split('\n');

    expect({
      exitCode: result.exitCode,
      stderr: result.stderr,
      files: result.files,
      firstLines: lines.slice(0, 3),
      lastLines: lines.slice(-2),
      readsNumber: calls[0]?.includes('number=30'),
    }).toEqual({
      exitCode: 0,
      stderr: '',
      files: [{ path: `/logs/job-${jobId}.log`, text: 'Check\tTest\tAssertionError\n' }],
      firstLines: ['{', '  "pullRequest": {', '    "number": 30,'],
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
            path: `/logs/job-${jobId}.log`,
          },
        },
      ],
    });
  });
});

describe('fyr pr feedback, when it cannot read', () => {
  test('prints the message of gh and exits 2 when a gh call fails', () => {
    const result = run(['pr', 'feedback', '9999', '--json'], () => {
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
    });
  });

  test.each([
    [['30'], 'pr feedback needs --json'],
    [['--json'], 'pr feedback needs a pull request number'],
    [[], 'pr feedback needs a pull request number'],
    [['30', '--json', '31'], "unexpected argument '31' for pr feedback"],
    [['30', '--json', '--verbose'], "unknown option '--verbose' for pr feedback"],
    [['abc', '--json'], "'abc' is not a pull request number"],
    [['0', '--json'], "'0' is not a pull request number"],
  ])('rejects the arguments %j without running gh', (feedbackArguments, problem) => {
    const result = run(['pr', 'feedback', ...feedbackArguments]);

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: ${problem}\n${usage}`,
      files: [],
    });
  });

  test('takes --json before the pull request number too', () => {
    const calls: string[][] = [];

    const result = run(['pr', 'feedback', '--json', '30'], makeFeedbackGh({}, calls));

    expect({ exitCode: result.exitCode, readsNumber: calls[0]?.includes('number=30') }).toEqual({
      exitCode: 0,
      readsNumber: true,
    });
  });
});
