import { describe, expect, test } from 'vitest';

import { runCliTest as run, usage } from '../../tests/cliHarness.ts';

describe('runCli', () => {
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
      stderr: `fyr: review needs a command: record or verdicts\n${usage}`,
    });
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
    const result = run(['pr', 'merge', '30']);

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: unknown pr command 'merge'\n${usage}`,
    });
  });
});
