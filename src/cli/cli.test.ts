import { chmodSync, lstatSync, mkdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { runCliTest as run, usage } from '../../tests/cliHarness.ts';
import { makeTemporaryFolder } from '../../tests/temporaryFolders.ts';
import type { InstallPaths } from '../core/install/install.ts';

const isRoot = process.getuid?.() === 0;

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

  test('rejects an unknown command with its name and the usage on stderr', () => {
    const result = run(['deploy']);

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: unknown command 'deploy'\n${usage}`,
    });
  });
});

const installedPackages = { '@effect/platform-node': '4.2.0', effect: '4.2.0' };

const installPackage = (source: string, name: string, version: string): void => {
  const folder = join(source, 'node_modules', name);

  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'package.json'), JSON.stringify({ name, version }));
};

const makeInstallPaths = (): InstallPaths => {
  const source = makeTemporaryFolder('fyr-cli-source-');
  const home = makeTemporaryFolder('fyr-cli-home-');

  mkdirSync(join(source, 'skills/tdd'), { recursive: true });
  mkdirSync(join(source, 'rules'));
  writeFileSync(join(source, 'rules/writing.md'), '# Writing\n');
  writeFileSync(join(source, 'package.json'), JSON.stringify({ dependencies: installedPackages }));

  for (const [name, version] of Object.entries(installedPackages)) {
    installPackage(source, name, version);
  }

  mkdirSync(join(home, '.claude'));

  return { home, source, claudeHome: join(home, '.claude'), codexHome: join(home, '.codex') };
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
        `link ~/.local/bin/fyr to ${join(paths.source, 'src/cli.ts')}`,
        'Made 3 changes.',
        '',
      ].join('\n'),
      stderr: '',
    });

    expect(readlinkSync(join(paths.home, '.claude/skills/tdd'))).toBe(
      join(paths.source, 'skills/tdd'),
    );

    expect(readlinkSync(join(paths.home, '.local/bin/fyr'))).toBe(join(paths.source, 'src/cli.ts'));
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

  test('fails --check when a package of the source is not installed', () => {
    const paths = makeInstallPaths();
    run(['install'], paths);
    rmSync(join(paths.source, 'node_modules/@effect/platform-node'), { recursive: true });

    const result = run(['install', '--check'], paths);

    expect(result).toMatchObject({
      exitCode: 1,
      stderr:
        "fyr: the package '@effect/platform-node' is not installed; " +
        `run \`pnpm install\` in ${paths.source}\n`,
    });

    expect(result.stdout).toMatch(/\nNothing to change\.\n$/);
  });

  test('fails --check when a package of the source has another version than its pin', () => {
    const paths = makeInstallPaths();
    run(['install'], paths);
    installPackage(paths.source, 'effect', '4.1.0');

    const result = run(['install', '--check'], paths);

    expect(result).toMatchObject({
      exitCode: 1,
      stderr: `fyr: the package 'effect' is 4.1.0, not 4.2.0; run \`pnpm install\` in ${paths.source}\n`,
    });
  });

  test('leaves the packages of the source to --check', () => {
    const paths = makeInstallPaths();
    rmSync(join(paths.source, 'node_modules/effect'), { recursive: true });

    const result = run(['install', '--dry-run'], paths);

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
