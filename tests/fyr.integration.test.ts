import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { makeTemporaryFolder } from './temporaryFolders.ts';

const entryPoint = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const usage = 'Usage: fyr [--help]\n       fyr install [--dry-run | --check]\n';

// The harness that runs the tests may set these, and they would point the command at its real folders.
const { CLAUDE_CONFIG_DIR: _claudeHome, CODEX_HOME: _codexHome, ...childEnv } = process.env;

test('runs fyr through a link to the original executable path', () => {
  const binDirectory = makeTemporaryFolder('fyr-bin-');
  const command = join(binDirectory, 'fyr');
  symlinkSync(entryPoint, command);

  const result = spawnSync(command, ['--help'], {
    encoding: 'utf8',
    env: { ...process.env, NODE_NO_WARNINGS: '1' },
  });

  expect({
    error: result.error?.message,
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  }).toEqual({
    error: undefined,
    status: 0,
    stdout: usage,
    stderr: '',
  });
});

describe('the fyr command', () => {
  test('runs the entry point with node and exits with the code runCli returns', () => {
    const result = spawnSync(process.execPath, [entryPoint, 'deploy'], {
      encoding: 'utf8',
      env: { ...process.env, NODE_NO_WARNINGS: '1' },
    });

    expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({
      status: 2,
      stdout: '',
      stderr: `fyr: unknown command 'deploy'\n${usage}`,
    });
  });

  test('installs from the package that holds the entry point into the HOME folder', () => {
    const packageRoot = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
    const home = makeTemporaryFolder('fyr-cli-home-');
    mkdirSync(join(home, '.claude'));

    const result = spawnSync(process.execPath, [entryPoint, 'install', '--dry-run'], {
      encoding: 'utf8',
      env: { ...childEnv, HOME: home, NODE_NO_WARNINGS: '1' },
    });

    expect({ status: result.status, firstLine: result.stdout.split('\n')[0] }).toEqual({
      status: 0,
      firstLine: `Source: ${packageRoot}`,
    });

    expect(result.stdout).toContain(`link ~/.claude/skills/tdd to ${packageRoot}/skills/tdd`);
  });

  test('installs Codex rules into the folder that CODEX_HOME names', () => {
    const home = makeTemporaryFolder('fyr-cli-home-');
    const codexHome = join(home, 'profiles/codex');
    mkdirSync(codexHome, { recursive: true });

    const result = spawnSync(process.execPath, [entryPoint, 'install', '--dry-run'], {
      encoding: 'utf8',
      env: { ...childEnv, HOME: home, CODEX_HOME: codexHome, NODE_NO_WARNINGS: '1' },
    });

    expect(result.status).toBe(0);

    expect(result.stdout).toContain('add block to ~/profiles/codex/AGENTS.md');
  });

  test('installs Claude Code rules into the folder that CLAUDE_CONFIG_DIR names', () => {
    const home = makeTemporaryFolder('fyr-cli-home-');
    const claudeHome = join(home, 'profiles/claude');
    mkdirSync(claudeHome, { recursive: true });

    const result = spawnSync(process.execPath, [entryPoint, 'install', '--dry-run'], {
      encoding: 'utf8',
      env: { ...childEnv, HOME: home, CLAUDE_CONFIG_DIR: claudeHome, NODE_NO_WARNINGS: '1' },
    });

    expect(result.status).toBe(0);

    expect(result.stdout).toContain('link ~/profiles/claude/rules/writing.md');
  });

  test('ignores an empty CLAUDE_CONFIG_DIR or CODEX_HOME', () => {
    const home = makeTemporaryFolder('fyr-cli-home-');
    const workingFolder = makeTemporaryFolder('fyr-cli-cwd-');

    const result = spawnSync(process.execPath, [entryPoint, 'install', '--dry-run'], {
      cwd: workingFolder,
      encoding: 'utf8',
      env: {
        ...childEnv,
        HOME: home,
        CLAUDE_CONFIG_DIR: '',
        CODEX_HOME: '',
        NODE_NO_WARNINGS: '1',
      },
    });

    expect(result.stdout).toContain('Skip Claude Code: ~/.claude does not exist');
    expect(result.stdout).toContain('Skip Codex: ~/.codex does not exist');
  });

  test('imports without running when argv[1] names a path that does not exist', () => {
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
