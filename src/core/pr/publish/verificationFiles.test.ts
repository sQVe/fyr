import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { withGit } from '../../../../tests/gitService.ts';
import { runGitIn } from '../../../../tests/rebaseRepository.ts';
import { makeTemporaryFolder } from '../../../../tests/temporaryFolders.ts';
import {
  describeVerificationNotes,
  filterVerificationFiles,
  isVerificationFile,
  readVerificationFiles,
} from './verificationFiles.ts';

describe('isVerificationFile', () => {
  test.each([
    '.github/workflows/ci.yml',
    '.github/workflows/nested/release.yaml',
    'stomme.toml',
    'packages/cli/stomme.toml',
    'knip.json',
    'packages/cli/knip.json',
    'stryker.config.json',
    'stryker.vitest.config.ts',
    'packages/cli/stryker.conf.mjs',
    'vitest.config.ts',
    'vitest.workspace.ts',
    'packages/cli/vitest.setup.ts',
    'vite.config.ts',
    'vite.config.mts',
    'packages/web/vite.config.js',
    'sgconfig.yml',
    'packages/cli/sgconfig.yml',
    'ast-grep/rules/no-raw-sql.yml',
    'packages/cli/ast-grep/rule.yml',
    '.dependency-cruiser.ts',
    '.dependency-cruiser.cjs',
    'packages/cli/.dependency-cruiser.json',
    'CODEOWNERS',
    '.github/CODEOWNERS',
    'docs/CODEOWNERS',
    'tests/laws/order.test.ts',
    'tests/laws/approval/gaps.test.ts',
    'packages/app/tests/laws/invariant.test.ts',
  ])('flags verification and governance path %s', (path) => {
    expect(isVerificationFile(path)).toBe(true);
  });

  test.each([
    '',
    '.github/workflows/',
    'ast-grep/',
    'tests/laws/',
    'src/index.ts',
    'tests/unit.test.ts',
    'docs/stomme/coding.md',
    'my-stomme.toml',
    'stomme.toml.bak',
    'my-knip.json',
    'knip.json.bak',
    'src/my-stryker.ts',
    'src/my-vitest.ts',
    'src/vite-env.d.ts',
    'vite.config.',
    'my-sgconfig.yml',
    'ast-grep-rules/rule.yml',
    'my.dependency-cruiser.ts',
    'CODEOWNERS.md',
    'tests/lawsExtra/order.test.ts',
    'sub/.github/workflows/ci.yml',
    'rules/workflow.md',
  ])('ignores unrelated path %j', (path) => {
    expect(isVerificationFile(path)).toBe(false);
  });
});

describe('filterVerificationFiles', () => {
  test('returns sorted unique matching paths and omits unrelated ones', () => {
    const result = filterVerificationFiles([
      'src/index.ts',
      'stomme.toml',
      '.github/workflows/ci.yml',
      'stomme.toml',
      'tests/laws/order.test.ts',
      'README.md',
    ]);

    expect(result).toEqual(['.github/workflows/ci.yml', 'stomme.toml', 'tests/laws/order.test.ts']);
  });

  test('returns an empty list when no verification file changed', () => {
    expect(filterVerificationFiles(['src/index.ts', 'tests/index.test.ts'])).toEqual([]);
  });
});

describe('describeVerificationNotes', () => {
  test('returns no lines when no verification file changed', () => {
    expect(describeVerificationNotes({ outcome: 'checked', files: [] })).toEqual([]);
  });

  test('formats one line per file and escapes control characters', () => {
    expect(
      describeVerificationNotes({
        outcome: 'checked',
        files: ['.github/workflows/ci.yml', 'tests/laws/a\nb.test.ts'],
      }),
    ).toEqual([
      'Verification file: .github/workflows/ci.yml',
      'Verification file: tests/laws/a\\u000ab.test.ts',
    ]);
  });

  test('reports an unknown diff on one line with control characters escaped', () => {
    expect(
      describeVerificationNotes({
        outcome: 'unknown',
        reason: 'base branch next\nfake is not in this repository',
      }),
    ).toEqual([
      'Verification files: unknown (base branch next\\u000afake is not in this repository)',
    ]);
  });
});

const makeRepository = () => {
  const folder = makeTemporaryFolder('fyr-verification-');
  const runGit = runGitIn(folder);

  const commitFile = (path: string, content: string, message: string): string => {
    const fullPath = join(folder, path);

    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content);
    runGit(['add', path]);
    runGit(['commit', '--quiet', '-m', message]);

    return runGit(['rev-parse', 'HEAD']).trim();
  };

  runGit(['init', '--quiet', '--initial-branch=main']);
  commitFile('README.md', 'hello\n', 'init');

  return { folder, runGit, commitFile };
};

describe('readVerificationFiles', () => {
  it.effect('returns no files when the diff touches only regular files', () =>
    Effect.gen(function* () {
      const repo = makeRepository();

      repo.runGit(['switch', '--quiet', '--create', 'feat/regular']);
      const head = repo.commitFile('src/app.ts', 'export const one = 1;\n', 'add app');

      const result = yield* readVerificationFiles({
        base: 'main',
        head,
        remote: 'origin',
        isSameRepository: true,
      }).pipe(withGit(repo.runGit));

      expect(result).toEqual({ outcome: 'checked', files: [] });
    }),
  );

  it.effect('lists added, edited and deleted verification files and ignores base-only edits', () =>
    Effect.gen(function* () {
      const repo = makeRepository();

      repo.commitFile('stomme.toml', 'schema = 1\n', 'add stomme');
      repo.commitFile('knip.json', '{}\n', 'add knip');

      repo.runGit(['switch', '--quiet', '--create', 'feat/config']);
      repo.commitFile('.github/workflows/ci.yml', 'name: CI\n', 'add workflow');
      repo.commitFile('stomme.toml', 'schema = 2\n', 'edit stomme');
      rmSync(join(repo.folder, 'knip.json'));
      repo.runGit(['add', 'knip.json']);
      repo.runGit(['commit', '--quiet', '-m', 'delete knip']);
      const head = repo.commitFile('src/app.ts', 'export const one = 1;\n', 'add app');

      // A verification file edited only on main after branching must not be flagged for this PR.
      repo.runGit(['switch', '--quiet', 'main']);
      repo.commitFile('CODEOWNERS', '* @owner\n', 'add codeowners on main');

      const result = yield* readVerificationFiles({
        base: 'main',
        head,
        remote: 'origin',
        isSameRepository: true,
      }).pipe(withGit(repo.runGit));

      expect(result).toEqual({
        outcome: 'checked',
        files: ['.github/workflows/ci.yml', 'knip.json', 'stomme.toml'],
      });
    }),
  );

  it.effect('flags a verification file moved out of a watched folder without hiding renames', () =>
    Effect.gen(function* () {
      const repo = makeRepository();

      repo.commitFile('tests/laws/order.test.ts', 'export const law = "exact same body";\n', 'law');
      repo.runGit(['switch', '--quiet', '--create', 'feat/move-law']);
      repo.runGit(['mv', 'tests/laws/order.test.ts', 'tests/order.test.ts']);
      repo.runGit(['commit', '--quiet', '-m', 'move law']);
      const head = repo.runGit(['rev-parse', 'HEAD']).trim();

      const result = yield* readVerificationFiles({
        base: 'main',
        head,
        remote: 'origin',
        isSameRepository: true,
      }).pipe(withGit(repo.runGit));

      expect(result).toEqual({
        outcome: 'checked',
        files: ['tests/laws/order.test.ts'],
      });
    }),
  );

  it.effect('prefers the remote tracking base over a stale local base on the same repository', () =>
    Effect.gen(function* () {
      const repo = makeRepository();

      // Local main stays behind while origin/main includes the stomme.toml commit already merged.
      repo.runGit(['switch', '--quiet', '--create', 'feat/after-main']);
      const remoteMain = repo.commitFile('stomme.toml', 'schema = 1\n', 'merged on origin');
      repo.runGit(['update-ref', 'refs/remotes/origin/main', remoteMain]);
      const head = repo.commitFile('src/feature.ts', 'export const x = 1;\n', 'feature');

      const sameRepo = yield* readVerificationFiles({
        base: 'main',
        head,
        remote: 'origin',
        isSameRepository: true,
      }).pipe(withGit(repo.runGit));

      expect(sameRepo).toEqual({ outcome: 'checked', files: [] });

      // On a fork, the push remote's main is ignored so local main is used instead.
      const forkRepo = yield* readVerificationFiles({
        base: 'main',
        head,
        remote: 'origin',
        isSameRepository: false,
      }).pipe(withGit(repo.runGit));

      expect(forkRepo).toEqual({ outcome: 'checked', files: ['stomme.toml'] });
    }),
  );

  it.effect('reports unknown when the base branch is not present locally', () =>
    Effect.gen(function* () {
      const repo = makeRepository();
      const head = repo.runGit(['rev-parse', 'HEAD']).trim();

      const result = yield* readVerificationFiles({
        base: 'missing',
        head,
        remote: 'origin',
        isSameRepository: true,
      }).pipe(withGit(repo.runGit));

      expect(result).toEqual({
        outcome: 'unknown',
        reason: 'base branch missing is not in this repository',
      });
    }),
  );

  it.effect('reports unknown when head and base have no common ancestor', () =>
    Effect.gen(function* () {
      const repo = makeRepository();

      repo.runGit(['switch', '--quiet', '--orphan', 'feat/orphan']);
      const head = repo.commitFile('stomme.toml', 'schema = 1\n', 'orphan');

      const result = yield* readVerificationFiles({
        base: 'main',
        head,
        remote: 'origin',
        isSameRepository: true,
      }).pipe(withGit(repo.runGit));

      expect(result).toEqual({
        outcome: 'unknown',
        reason: 'no merge base with main',
      });
    }),
  );
});
