import { describe, expect, test } from 'vitest';

import {
  makeOpenPullRequestsResponse,
  makeSummaryResponse,
  pullRequestNode,
} from '../../tests/stackResponse.ts';
import { storeFiles } from '../../tests/storeFiles.ts';
import type { RunGit } from '../core/git.ts';
import type { InstallPaths } from '../core/install/install.ts';
import type { RunGh } from '../core/pr/gh/gh.ts';
import { runCli } from './cli.ts';

interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const unusedPaths: InstallPaths = {
  home: '/nonexistent/home',
  source: '/nonexistent/source',
  claudeHome: '/nonexistent/home/.claude',
  codexHome: '/nonexistent/home/.codex',
};

const refuseGit: RunGit = () => {
  throw new Error('this command must not run git');
};

const refuseWait = {
  sleep: () => {
    throw new Error('this command must not sleep');
  },
  now: () => {
    throw new Error('this command must not read the clock');
  },
  findStateFolder: () => {
    throw new Error('this command must not look for the state folder');
  },
  makeLogFolder: () => {
    throw new Error('this command must not make a folder for logs');
  },
  files: storeFiles,
};

const run = (
  cliArguments: string[],
  runGh: RunGh,
  runGit = refuseGit,
  ghRepository?: string,
): CliResult => {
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
    { ...refuseWait, runGh, runGit, ghRepository },
  );

  return { exitCode, stdout, stderr };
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

const readNumberArgument = (ghArguments: string[]): number | undefined => {
  const numberArgument = ghArguments.find((argument) => argument.startsWith('number='));

  return numberArgument === undefined ? undefined : Number(numberArgument.slice('number='.length));
};

// Answers a summary for each number query from `nodes`, and the open list for the other query.
const fakeGh = (nodes: Record<string, unknown>[], calls: string[][] = []): RunGh => {
  return (ghArguments) => {
    calls.push(ghArguments);

    const number = readNumberArgument(ghArguments);

    if (number === undefined) {
      return makeOpenPullRequestsResponse(nodes.filter((node) => node.state === 'OPEN'));
    }

    const node = nodes.find((candidate) => candidate.number === number);

    return makeSummaryResponse(node ?? pullRequestNode(number));
  };
};

const fakeGit = (currentBranch: string): RunGit => {
  return (gitArguments) => {
    if (gitArguments[0] === 'branch') {
      return `${currentBranch}\n`;
    }

    return 'false\n';
  };
};

const failingGh: RunGh = () => {
  throw new Error('gh: Not Found (HTTP 404)');
};

const failingGit: RunGit = () => {
  throw new Error('git: not a git repository');
};

const secondPageGh: RunGh = () => makeOpenPullRequestsResponse([], true);

const pickerAndTutor = [
  pullRequestNode(89, { headRefName: 'tutor' }),
  pullRequestNode(90, { headRefName: 'picker' }),
];

describe('fyr pr stack', () => {
  test('prints only the named pull requests with --only and runs no git', () => {
    const calls: string[][] = [];

    const result = run(['pr', 'stack', '--only', '89'], fakeGh(pickerAndTutor, calls));

    expect(result).toEqual({
      exitCode: 0,
      stdout: 'PR: open 89 given base=main head=tutor oid=oid89\n',
      stderr: '',
    });

    expect(calls.map(readNumberArgument)).toEqual([89]);
  });

  test('prints every named pull request', () => {
    const result = run(['pr', 'stack', '--only', '90', '89'], fakeGh(pickerAndTutor));

    expect(result.stdout).toBe(
      [
        'PR: open 89 given base=main head=tutor oid=oid89',
        'PR: open 90 given base=main head=picker oid=oid90',
        '',
      ].join('\n'),
    );
  });

  test('adds the current branch and its stack to the given pull requests', () => {
    const result = run(['pr', 'stack', '89'], fakeGh(pickerAndTutor), fakeGit('picker'));

    expect(result).toEqual({
      exitCode: 0,
      stdout: [
        'PR: open 89 given base=main head=tutor oid=oid89',
        'PR: open 90 current base=main head=picker oid=oid90',
        '',
      ].join('\n'),
      stderr: '',
    });
  });

  test('prints only the given pull requests and reads no open list without a current branch', () => {
    const calls: string[][] = [];

    const result = run(['pr', 'stack', '89'], fakeGh(pickerAndTutor, calls), fakeGit(''));

    expect(result).toEqual({
      exitCode: 0,
      stdout: 'PR: open 89 given base=main head=tutor oid=oid89\n',
      stderr: '',
    });

    expect(calls.map(readNumberArgument)).toEqual([89]);
  });

  test('exits 2 and runs nothing when GH_REPO is set without --only', () => {
    const calls: string[][] = [];

    const result = run(['pr', 'stack', '89'], fakeGh(pickerAndTutor, calls), refuseGit, 'o/r');

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: 'fyr: pr stack needs --only when GH_REPO names the repository\n',
    });

    expect(calls).toEqual([]);
  });

  test('prints the named pull requests with --only when GH_REPO is set', () => {
    const result = run(['pr', 'stack', '--only', '89'], fakeGh(pickerAndTutor), refuseGit, 'o/r');

    expect(result).toEqual({
      exitCode: 0,
      stdout: 'PR: open 89 given base=main head=tutor oid=oid89\n',
      stderr: '',
    });
  });

  test('exits 1 when no open pull request is printed', () => {
    const merged = [pullRequestNode(7, { state: 'MERGED', headRefName: 'gone' })];

    const result = run(['pr', 'stack', '--only', '7'], fakeGh(merged));

    expect(result).toEqual({
      exitCode: 1,
      stdout: 'PR: merged 7 given base=main head=gone oid=oid7\n',
      stderr: '',
    });
  });

  test('prints what it found, reports a broken walk and exits 2', () => {
    const cycle = [
      pullRequestNode(1, { baseRefName: 'two', headRefName: 'one' }),
      pullRequestNode(2, { baseRefName: 'one', headRefName: 'two' }),
    ];

    const result = run(['pr', 'stack'], fakeGh(cycle), fakeGit('two'));

    expect(result).toEqual({
      exitCode: 2,
      stdout: [
        'PR: open 1 stack base=two head=one oid=oid1',
        'PR: open 2 current base=one head=two oid=oid2',
        '',
      ].join('\n'),
      stderr: 'fyr: pr stack: the pull requests #1 and #2 form a cycle\n',
    });
  });

  test('reports a failed gh call and exits 2', () => {
    const result = run(['pr', 'stack', '--only', '89'], failingGh);

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: 'fyr: pr stack stopped: gh: Not Found (HTTP 404)\n',
    });
  });

  test('reports a failed git call and exits 2', () => {
    const result = run(['pr', 'stack'], fakeGh([]), failingGit);

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: 'fyr: pr stack stopped: git: not a git repository\n',
    });
  });

  test('reports a second page of open pull requests and exits 2', () => {
    const result = run(['pr', 'stack'], secondPageGh, fakeGit('one'));

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr:
        "fyr: pr stack stopped: gh returned more than 100 entries in 'pullRequests', and fyr reads only the first 100\n",
    });
  });

  test('rejects --only without a pull request number', () => {
    const result = run(['pr', 'stack', '--only'], fakeGh([]));

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: pr stack --only needs a pull request number\n${usage}`,
    });
  });

  test('rejects an argument that is not a pull request number', () => {
    const result = run(['pr', 'stack', '89', 'x9'], fakeGh([]));

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: 'x9' is not a pull request number\n${usage}`,
    });
  });

  test('rejects --only after a pull request number', () => {
    const result = run(['pr', 'stack', '89', '--only'], fakeGh([]));

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: '--only' is not a pull request number\n${usage}`,
    });
  });
});
