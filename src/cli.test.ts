import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { runCli } from './cli.ts';

interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const run = (cliArguments: string[]): CliResult => {
  let stdout = '';
  let stderr = '';

  const exitCode = runCli(cliArguments, {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });

  return { exitCode, stdout, stderr };
};

describe('runCli', () => {
  test('prints the usage for --help', () => {
    const result = run(['--help']);

    expect(result).toEqual({ exitCode: 0, stdout: 'Usage: fyr [--help]\n', stderr: '' });
  });

  test('prints the usage when no command is given', () => {
    const result = run([]);

    expect(result).toEqual({ exitCode: 0, stdout: run(['--help']).stdout, stderr: '' });
  });

  test('rejects an unknown command with its name and the usage on stderr', () => {
    const result = run(['deploy']);

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: "fyr: unknown command 'deploy'\nUsage: fyr [--help]\n",
    });
  });
});

describe('the fyr command', () => {
  test('runs the entry point with node and exits with the code runCli returns', () => {
    const entryPoint = fileURLToPath(new URL('cli.ts', import.meta.url));

    const result = spawnSync(process.execPath, [entryPoint, 'deploy'], {
      encoding: 'utf8',
      env: { ...process.env, NODE_NO_WARNINGS: '1' },
    });

    expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({
      status: 2,
      stdout: '',
      stderr: run(['deploy']).stderr,
    });
  });

  test('imports without running when argv[1] names a path that does not exist', () => {
    const entryPoint = fileURLToPath(new URL('cli.ts', import.meta.url));
    const script = `process.argv[1] = '/missing/fyr'; await import(${JSON.stringify(entryPoint)});`;

    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
      encoding: 'utf8',
      env: { ...process.env, NODE_NO_WARNINGS: '1' },
    });

    expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({
      status: 0,
      stdout: '',
      stderr: '',
    });
  });
});
