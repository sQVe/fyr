import { describe, expect, test } from 'vitest';

import { makeFeedbackGh } from '../../tests/feedbackGh.ts';
import type { FeedbackGitHub } from '../../tests/feedbackGh.ts';
import { actionsCheckRun } from '../../tests/feedbackResponse.ts';
import { storeFiles } from '../../tests/storeFiles.ts';
import type { InstallPaths } from '../core/install/install.ts';
import { GhExitError } from '../core/pr/gh/gh.ts';
import type { RunGh } from '../core/pr/gh/gh.ts';
import { runCli } from './cli.ts';

interface WrittenFile {
  path: unknown;
  text: unknown;
}

const unusedPaths: InstallPaths = {
  home: '/nonexistent/home',
  source: '/nonexistent/source',
  claudeHome: '/nonexistent/home/.claude',
  codexHome: '/nonexistent/home/.codex',
};

const refuseGh: RunGh = () => {
  throw new Error('this command must not run gh');
};

const run = (cliArguments: string[], runGh = refuseGh) => {
  const files: WrittenFile[] = [];
  let stdout = '';
  let stderr = '';

  const exitCode = runCli(
    cliArguments,
    {
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
    },
    unusedPaths,
    {
      runGh,
      runGit: () => {
        throw new Error('this command must not run git');
      },
      ghRepository: undefined,
      sleep: () => {
        throw new Error('this command must not sleep');
      },
      now: () => {
        throw new Error('this command must not read the clock');
      },
      findStateFolder: () => {
        throw new Error('this command must not look for the state folder');
      },
      makeLogFolder: () => '/logs',
      files: {
        ...storeFiles,
        writeFileSync: (path, text) => {
          files.push({ path, text });
        },
      },
    },
  );

  return { exitCode, stdout, stderr, files };
};

const usage = [
  'Usage: fyr [--help]',
  '       fyr install [--dry-run | --check | --help]',
  '       fyr pr status [<pr>]',
  '       fyr pr stack [<pr>...]',
  '       fyr pr stack --only <pr>...',
  '       fyr pr rebased <old-base> <old-head> <new-base> <new-head>',
  '       fyr pr feedback <pr> --json',
  '       fyr pr wait [<pr>] [--until ready|green|any-change] [--timeout <minutes>]',
  '         exits 3 when the timeout passes first',
  '',
].join('\n');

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
      throw new GhExitError('gh: Could not resolve to a PullRequest with the number of 9999.', 1);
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
