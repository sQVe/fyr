import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { runGit } from './git.ts';

let repository: string;

beforeEach(() => {
  repository = mkdtempSync(path.join(tmpdir(), 'fyr-git-'));

  execFileSync('git', ['init', '--quiet', '--initial-branch=main', repository], {
    env: { PATH: process.env['PATH'] },
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(repository, { recursive: true, force: true });
});

describe('runGit', () => {
  test('ignores inherited GIT_DIR and GIT_INDEX_FILE', async () => {
    writeFileSync(path.join(repository, 'file.txt'), 'content\n');
    vi.stubEnv('GIT_DIR', path.join(repository, 'missing-git-dir'));
    vi.stubEnv('GIT_INDEX_FILE', path.join(repository, 'missing-index'));

    await runGit(['add', 'file.txt'], { cwd: repository });

    const staged = execFileSync('git', ['diff', '--cached', '--name-only'], {
      cwd: repository,
      env: { PATH: process.env['PATH'] },
      encoding: 'utf8',
    });

    expect(staged).toBe('file.txt\n');
  });

  test('throws with the git arguments and stderr when git fails', async () => {
    vi.stubEnv('LC_ALL', 'C');

    await expect(
      runGit(['rev-parse', '--verify', 'refs/heads/missing'], { cwd: repository }),
    ).rejects.toThrow(
      new Error(
        'git rev-parse --verify refs/heads/missing failed: fatal: Needed a single revision',
      ),
    );
  });

  test('throws with the spawn error when git writes no stderr', async () => {
    vi.stubEnv('PATH', path.join(repository, 'no-binaries'));

    await expect(runGit(['--version'], { cwd: repository })).rejects.toThrow(
      /^git --version failed: spawn git ENOENT$/u,
    );
  });

  test('refuses to run without an absolute working directory', async () => {
    const options = JSON.parse('{}') as { cwd: string };

    await expect(runGit(['rev-parse', '--git-dir'], options)).rejects.toThrow(
      new Error('git rev-parse --git-dir needs an absolute working directory'),
    );

    await expect(runGit(['rev-parse', '--git-dir'], { cwd: '.' })).rejects.toThrow(
      new Error('git rev-parse --git-dir needs an absolute working directory'),
    );
  });

  test('keeps GIT_ variables from an environment the caller passes', async () => {
    writeFileSync(path.join(repository, 'file.txt'), 'content\n');
    const otherIndex = path.join(repository, 'other-index');

    await runGit(['add', 'file.txt'], {
      cwd: repository,
      environment: { PATH: process.env['PATH'], GIT_INDEX_FILE: otherIndex },
    });

    const realIndexEntries = await runGit(['ls-files', '--stage'], { cwd: repository });

    const otherIndexEntries = await runGit(['ls-files'], {
      cwd: repository,
      environment: { PATH: process.env['PATH'], GIT_INDEX_FILE: otherIndex },
    });

    expect({ realIndexEntries, otherIndexEntries }).toEqual({
      realIndexEntries: '',
      otherIndexEntries: 'file.txt',
    });
  });

  test('returns stdout without the trailing newline', async () => {
    const branch = await runGit(['symbolic-ref', '--short', 'HEAD'], { cwd: repository });

    expect(branch).toBe('main');
  });

  test('returns stdout larger than the default child process buffer', async () => {
    const content = 'x'.repeat(2 * 1024 * 1024);
    writeFileSync(path.join(repository, 'large.txt'), content);
    const blob = await runGit(['hash-object', '-w', 'large.txt'], { cwd: repository });

    const output = await runGit(['cat-file', 'blob', blob], { cwd: repository });

    expect(output).toHaveLength(content.length);
  });

  test('writes the input to stdin', async () => {
    writeFileSync(path.join(repository, 'file.txt'), 'content\n');
    const fromFile = await runGit(['hash-object', 'file.txt'], { cwd: repository });

    const fromInput = await runGit(['hash-object', '--stdin'], {
      cwd: repository,
      input: 'content\n',
    });

    expect(fromInput).toBe(fromFile);
  });

  test('resolves when git exits without reading the input', async () => {
    const input = 'x'.repeat(16 * 1024 * 1024);

    const version = await runGit(['--version'], { cwd: repository, input });

    expect(version).toMatch(/^git version /u);
  });

  test('keeps leading and trailing spaces in stdout', async () => {
    const indexPath = await runGit(['rev-parse', '--git-path', ' index '], { cwd: repository });

    expect(indexPath).toBe('.git/ index ');
  });

  test('keeps variables that do not start with GIT_', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'fyr-home-'));
    writeFileSync(path.join(home, '.gitconfig'), '[fyr]\n\tmarker = kept\n');
    vi.stubEnv('HOME', home);

    const marker = await runGit(['config', '--global', 'fyr.marker'], { cwd: repository });

    rmSync(home, { recursive: true, force: true });
    expect(marker).toBe('kept');
  });
});
