import { chmodSync, lstatSync, mkdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { runCliEffect, unusedPaths, usage, withCliServices } from '../../tests/cliHarness.ts';
import type { CliResult } from '../../tests/cliHarness.ts';
import { makeTemporaryFolder } from '../../tests/temporaryFolders.ts';
import type { InstallPaths } from '../core/install/install.ts';

const isRoot = process.getuid?.() === 0;

const run = (cliArguments: string[], paths = unusedPaths): Effect.Effect<CliResult> =>
  runCliEffect(cliArguments, paths, {}).pipe(withCliServices);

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
  mkdirSync(join(source, 'external-skills'));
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
  it.effect('makes the links, prints each change and exits 0', () =>
    Effect.gen(function* () {
      const paths = makeInstallPaths();

      const result = yield* run(['install'], paths);

      expect(result).toEqual({
        exitCode: 0,
        stdout: [
          `Source: ${paths.source}`,
          'Skip Codex: ~/.codex does not exist',
          'Skip Pi: ~/.pi/agent does not exist',
          'Skip Antigravity: ~/.gemini/config does not exist',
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

      expect(readlinkSync(join(paths.home, '.local/bin/fyr'))).toBe(
        join(paths.source, 'src/cli.ts'),
      );
    }),
  );

  it.effect('says so when everything is already installed', () =>
    Effect.gen(function* () {
      const paths = makeInstallPaths();

      yield* run(['install'], paths);
      const result = yield* run(['install'], paths);

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toMatch(/\nNothing to change\.\n$/);
    }),
  );

  it.effect('prints the plan for --dry-run and writes nothing', () =>
    Effect.gen(function* () {
      const paths = makeInstallPaths();

      const result = yield* run(['install', '--dry-run'], paths);

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('link ~/.claude/skills/tdd to ');
      expect(result.stdout).toMatch(/\nDry run: wrote nothing\.\n$/);
      expect(() => lstatSync(join(paths.home, '.claude/skills/tdd'))).toThrow(/ENOENT/);
    }),
  );

  it.effect('fails --check while a change is pending and writes nothing', () =>
    Effect.gen(function* () {
      const paths = makeInstallPaths();

      const result = yield* run(['install', '--check'], paths);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toBe('fyr: the install is out of date; run `fyr install`\n');
      expect(() => lstatSync(join(paths.home, '.claude/skills/tdd'))).toThrow(/ENOENT/);
    }),
  );

  it.effect('passes --check once everything is installed', () =>
    Effect.gen(function* () {
      const paths = makeInstallPaths();

      yield* run(['install'], paths);
      const result = yield* run(['install', '--check'], paths);

      expect(result).toMatchObject({ exitCode: 0, stderr: '' });
    }),
  );

  it.effect('fails --check when a package of the source is not installed', () =>
    Effect.gen(function* () {
      const paths = makeInstallPaths();

      yield* run(['install'], paths);
      rmSync(join(paths.source, 'node_modules/@effect/platform-node'), { recursive: true });

      const result = yield* run(['install', '--check'], paths);

      expect(result).toMatchObject({
        exitCode: 1,
        stderr:
          "fyr: the package '@effect/platform-node' is not installed; " +
          `run \`pnpm install\` in ${paths.source}\n`,
      });

      expect(result.stdout).toMatch(/\nNothing to change\.\n$/);
    }),
  );

  it.effect('fails --check when a package of the source has another version than its pin', () =>
    Effect.gen(function* () {
      const paths = makeInstallPaths();

      yield* run(['install'], paths);
      installPackage(paths.source, 'effect', '4.1.0');

      const result = yield* run(['install', '--check'], paths);

      expect(result).toMatchObject({
        exitCode: 1,
        stderr: `fyr: the package 'effect' is 4.1.0, not 4.2.0; run \`pnpm install\` in ${paths.source}\n`,
      });
    }),
  );

  it.effect('leaves the packages of the source to --check', () =>
    Effect.gen(function* () {
      const paths = makeInstallPaths();
      rmSync(join(paths.source, 'node_modules/effect'), { recursive: true });

      const result = yield* run(['install', '--dry-run'], paths);

      expect(result).toMatchObject({ exitCode: 0, stderr: '' });
    }),
  );

  it.effect('refuses to write anything while a conflict exists', () =>
    Effect.gen(function* () {
      const paths = makeInstallPaths();
      mkdirSync(join(paths.home, '.claude/skills/tdd'), { recursive: true });

      const result = yield* run(['install'], paths);

      expect(result.exitCode).toBe(1);

      expect(result.stdout).toContain(
        'conflict ~/.claude/skills/tdd: a folder that fyr does not own',
      );

      expect(result.stderr).toBe(
        'fyr: install wrote nothing; move or remove each conflict, then run it again\n',
      );

      expect(() => lstatSync(join(paths.home, '.claude/rules/writing.md'))).toThrow(/ENOENT/);
    }),
  );

  it.effect('prints the usage for install --help', () =>
    Effect.gen(function* () {
      expect(yield* run(['install', '--help'])).toEqual({
        exitCode: 0,
        stdout: usage,
        stderr: '',
      });
    }),
  );

  it.effect('rejects a second option with the usage', () =>
    Effect.gen(function* () {
      const result = yield* run(['install', '--check', '--dry-run']);

      expect(result).toEqual({
        exitCode: 2,
        stdout: '',
        stderr: `fyr: unknown option '--dry-run' for install\n${usage}`,
      });
    }),
  );

  it.effect.skipIf(isRoot)('reports a failed write as an error and exits 1', () =>
    Effect.gen(function* () {
      const paths = makeInstallPaths();
      chmodSync(join(paths.home, '.claude'), 0o500);

      const result = yield* run(['install'], paths);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toMatch(/^fyr: install stopped: EACCES/);
    }),
  );

  it.effect.skipIf(isRoot)('reports a failed plan as an error and exits 1', () =>
    Effect.gen(function* () {
      const paths = makeInstallPaths();
      chmodSync(join(paths.home, '.claude'), 0o000);

      const result = yield* run(['install', '--dry-run'], paths);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toMatch(/^fyr: install stopped: EACCES/);
    }),
  );

  it.effect('rejects an unknown option with the usage', () =>
    Effect.gen(function* () {
      const result = yield* run(['install', '--force']);

      expect(result).toEqual({
        exitCode: 2,
        stdout: '',
        stderr: `fyr: unknown option '--force' for install\n${usage}`,
      });
    }),
  );
});
