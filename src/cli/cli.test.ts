import { describe, expect, test } from 'vitest';

import { runCliTest as run, usage } from '../../tests/cliHarness.ts';
import { usage as exportedUsage } from './cli.ts';

describe('runCli', () => {
  test('exports the whole usage text', () => {
    expect(exportedUsage).toBe(usage);
  });

  test('prints the usage for --help', () => {
    const result = run(['--help']);

    expect(result).toEqual({ exitCode: 0, stdout: usage, stderr: '' });
  });

  test('prints the usage when no command is given', () => {
    const result = run([]);

    expect(result).toEqual({ exitCode: 0, stdout: usage, stderr: '' });
  });

  test('runs fyr grant', () => {
    const result = run(['grant']);

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: grant needs a command: start, show or end\n${usage}`,
    });
  });

  test('runs fyr review', () => {
    const result = run(['review']);

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: review needs a command: record, verdicts or status\n${usage}`,
    });
  });

  test.each([
    {
      cliArguments: [
        'review',
        'record',
        '--report',
        'round.md',
        '--base',
        'main',
        '--head',
        'HEAD',
        '--from',
        'main',
        '--status',
        'done',
        '--independence',
        'kept',
        '--findings',
        'findings.json',
      ],
      problem: '"done" is not a review status; use complete or incomplete',
    },
    {
      cliArguments: ['review', 'verdicts', '--report', 'round.md'],
      problem: 'review verdicts needs --verdicts <json-file>',
    },
  ])('runs $cliArguments.1 of fyr review with its options', ({ cliArguments, problem }) => {
    const result = run(cliArguments);

    expect(result).toEqual({ exitCode: 2, stdout: '', stderr: `fyr: ${problem}\n${usage}` });
  });

  test('rejects an unknown command with its name and the usage on stderr', () => {
    const result = run(['deploy']);

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: unknown command 'deploy'\n${usage}`,
    });
  });
});

describe('fyr pr', () => {
  test('rejects pr without a command', () => {
    const result = run(['pr']);

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: pr needs a command\n${usage}`,
    });
  });

  test('rejects an unknown pr command', () => {
    const result = run(['pr', 'close', '30']);

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: unknown pr command 'close'\n${usage}`,
    });
  });
});

describe('fyr argument errors', () => {
  test.each([
    {
      cliArguments: ['install', '--help', '--check'],
      problem: "unknown option '--check' for install",
    },
    { cliArguments: ['install', 'foo'], problem: "unexpected argument 'foo' for install" },
    {
      cliArguments: ['pr', 'rebased', 'a', 'b', 'c', 'd', 'e'],
      problem: "unexpected argument 'e' for pr rebased",
    },
    { cliArguments: ['install', '--check', '--check'], problem: '--check was given twice' },
    {
      cliArguments: ['grant', 'start', 'full-stop', '--source', 'owner'],
      problem: 'grant start needs --branch <branch>',
    },
    {
      cliArguments: ['pr', 'status', '--json'],
      problem: "'--json' is not a pull request number",
    },
    {
      cliArguments: ['pr', 'stack', '--only', '--only'],
      problem: "'--only' is not a pull request number",
    },
    {
      cliArguments: ['pr', 'stack', '-x'],
      problem: "'-x' is not a pull request number",
    },
    { cliArguments: ['pr', 'feedback', 'abc'], problem: 'pr feedback needs --json' },
    {
      cliArguments: ['pr', 'wait', 'x', '--until', 'bogus'],
      problem: "'x' is not a pull request number",
    },
    { cliArguments: ['pr', '--help'], problem: "unknown pr command '--help'" },
  ])('reports the problem and the usage for $cliArguments', ({ cliArguments, problem }) => {
    const result = run(cliArguments);

    expect(result).toEqual({ exitCode: 2, stdout: '', stderr: `fyr: ${problem}\n${usage}` });
  });
});
