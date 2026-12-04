import { spawnSync } from 'node:child_process';
import { chmodSync, lstatSync, mkdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { makeTemporaryFolder } from '../../tests/temporaryFolders.ts';
import type { InstallPaths } from '../core/install/install.ts';
import { runCli } from './cli.ts';

interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const unusedPaths: InstallPaths = {
  home: '/nonexistent/home',
  source: '/nonexistent/source',
  codexHome: '/nonexistent/home/.codex',
};

const run = (cliArguments: string[], paths = unusedPaths): CliResult => {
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
    paths,
  );

  return { exitCode, stdout, stderr };
};

const isRoot = process.getuid?.() === 0;

const usage = 'Usage: fyr [--help]\n       fyr install [--dry-run | --check]\n';

describe('runCli', () => {
  test('prints the usage for --help', () => {
    const result = run(['--help']);

    expect(result).toEqual({ exitCode: 0, stdout: usage, stderr: '' });
  });

  test('prints the usage when no command is given', () => {
    const result = run([]);

    expect(result).toEqual({ exitCode: 0, stdout: usage, stderr: '' });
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

const makeInstallPaths = (): InstallPaths => {
  const source = makeTemporaryFolder('fyr-cli-source-');
  const home = makeTemporaryFolder('fyr-cli-home-');

  mkdirSync(join(source, 'skills/tdd'), { recursive: true });
  mkdirSync(join(source, 'rules'));
  writeFileSync(join(source, 'rules/writing.md'), '# Writing\n');
  mkdirSync(join(home, '.claude'));

  return { home, source, codexHome: join(home, '.codex') };
};

describe('fyr install', () => {
  test('makes the links, prints each change and exits 0', () => {
    const paths = makeInstallPaths();

    const result = run(['install'], paths);

    expect(result).toEqual({
      exitCode: 0,
      stdout: [
        `Source: ${paths.source}`,
        'Skip Codex: ~/.codex does not exist',
        'Skip Pi: ~/.pi/agent does not exist',
        `link ~/.claude/skills/tdd to ${join(paths.source, 'skills/tdd')}`,
        `link ~/.claude/rules/writing.md to ${join(paths.source, 'rules/writing.md')}`,
        'Made 2 changes.',
        '',
      ].join('\n'),
      stderr: '',
    });

    expect(readlinkSync(join(paths.home, '.claude/skills/tdd'))).toBe(
      join(paths.source, 'skills/tdd'),
    );
  });

  test('says so when everything is already installed', () => {
    const paths = makeInstallPaths();
    run(['install'], paths);

    const result = run(['install'], paths);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/\nNothing to change\.\n$/);
  });

  test('prints the plan for --dry-run and writes nothing', () => {
    const paths = makeInstallPaths();

    const result = run(['install', '--dry-run'], paths);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('link ~/.claude/skills/tdd to ');
    expect(result.stdout).toMatch(/\nDry run: wrote nothing\.\n$/);
    expect(() => lstatSync(join(paths.home, '.claude/skills/tdd'))).toThrow(/ENOENT/);
  });

  test('fails --check while a change is pending and writes nothing', () => {
    const paths = makeInstallPaths();

    const result = run(['install', '--check'], paths);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('fyr: the install is out of date; run `fyr install`\n');
    expect(() => lstatSync(join(paths.home, '.claude/skills/tdd'))).toThrow(/ENOENT/);
  });

  test('passes --check once everything is installed', () => {
    const paths = makeInstallPaths();
    run(['install'], paths);

    const result = run(['install', '--check'], paths);

    expect(result).toMatchObject({ exitCode: 0, stderr: '' });
  });

  test('refuses to write anything while a conflict exists', () => {
    const paths = makeInstallPaths();
    mkdirSync(join(paths.home, '.claude/skills/tdd'), { recursive: true });

    const result = run(['install'], paths);

    expect(result.exitCode).toBe(1);

    expect(result.stdout).toContain(
      'conflict ~/.claude/skills/tdd: a folder that fyr does not own',
    );

    expect(result.stderr).toBe(
      'fyr: install wrote nothing; move or remove each conflict, then run it again\n',
    );

    expect(() => lstatSync(join(paths.home, '.claude/rules/writing.md'))).toThrow(/ENOENT/);
  });

  test('prints the usage for install --help', () => {
    expect(run(['install', '--help'])).toEqual({ exitCode: 0, stdout: usage, stderr: '' });
  });

  test('rejects a second option with the usage', () => {
    const result = run(['install', '--check', '--dry-run']);

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: unknown option '--dry-run' for install\n${usage}`,
    });
  });

  test.skipIf(isRoot)('reports a failed write as an error and exits 1', () => {
    const paths = makeInstallPaths();
    chmodSync(join(paths.home, '.claude'), 0o500);

    const result = run(['install'], paths);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/^fyr: install stopped: EACCES/);
  });

  test.skipIf(isRoot)('reports a failed plan as an error and exits 1', () => {
    const paths = makeInstallPaths();
    chmodSync(join(paths.home, '.claude'), 0o000);

    const result = run(['install', '--dry-run'], paths);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/^fyr: install stopped: EACCES/);
  });

  test('rejects an unknown option with the usage', () => {
    const result = run(['install', '--force']);

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: unknown option '--force' for install\n${usage}`,
    });
  });
});

describe('the fyr command', () => {
  test('runs the entry point with node and exits with the code runCli returns', () => {
    const entryPoint = fileURLToPath(new URL('../cli.ts', import.meta.url));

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

  test('installs from the package that holds the entry point into the HOME folder', () => {
    const entryPoint = fileURLToPath(new URL('../cli.ts', import.meta.url));
    const packageRoot = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');
    const home = makeTemporaryFolder('fyr-cli-home-');
    mkdirSync(join(home, '.claude'));

    const result = spawnSync(process.execPath, [entryPoint, 'install', '--dry-run'], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, NODE_NO_WARNINGS: '1' },
    });

    expect({ status: result.status, firstLine: result.stdout.split('\n')[0] }).toEqual({
      status: 0,
      firstLine: `Source: ${packageRoot}`,
    });

    expect(result.stdout).toContain(`link ~/.claude/skills/tdd to ${packageRoot}/skills/tdd`);
  });

  test('installs Codex rules into the folder that CODEX_HOME names', () => {
    const entryPoint = fileURLToPath(new URL('../cli.ts', import.meta.url));
    const home = makeTemporaryFolder('fyr-cli-home-');
    const codexHome = join(home, 'profiles/codex');
    mkdirSync(codexHome, { recursive: true });

    const result = spawnSync(process.execPath, [entryPoint, 'install', '--dry-run'], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, CODEX_HOME: codexHome, NODE_NO_WARNINGS: '1' },
    });

    expect(result.stdout).toContain('add block to ~/profiles/codex/AGENTS.md');
  });

  test('imports without running when argv[1] names a path that does not exist', () => {
    const entryPoint = fileURLToPath(new URL('../cli.ts', import.meta.url));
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
