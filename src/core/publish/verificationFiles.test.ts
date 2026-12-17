import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { withGit } from '../../../tests/gitService.ts';
import { runGitIn } from '../../../tests/rebaseRepository.ts';
import { makeTemporaryFolder } from '../../../tests/temporaryFolders.ts';
import type { RunGit } from '../git.ts';
import { CommandFailureError } from '../process.ts';
import {
  confirmVerificationFiles,
  describeVerificationNotes,
  isVerificationFile,
  readVerificationFiles,
} from './verificationFiles.ts';
import type { VerificationFilesResult } from './verificationFiles.ts';

describe('isVerificationFile', () => {
  test.each([
    '.github/workflows/ci.yml',
    '.github/workflows/nested/release.yaml',
    'templates/.github/workflows/ci.yml',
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
    'my-sgconfig.yml',
    'ast-grep-rules/rule.yml',
    'my-ast-grep/rule.yml',
    'my.dependency-cruiser.ts',
    'CODEOWNERS.md',
    'tests/lawsExtra/order.test.ts',
    'rules/workflow.md',
  ])('ignores unrelated path %j', (path) => {
    expect(isVerificationFile(path)).toBe(false);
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

const compareWithMain = (
  repo: ReturnType<typeof makeRepository>,
  head: string,
  runGit: RunGit = repo.runGit,
) => {
  const baseHead = repo.runGit(['rev-parse', 'main']).trim();

  return readVerificationFiles({ base: 'main', baseHead, head }).pipe(withGit(runGit));
};

describe('confirmVerificationFiles', () => {
  const listed = { outcome: 'checked', files: ['knip.json'] } satisfies VerificationFilesResult;

  test.each([
    ['a push that landed', [{ write: { kind: 'push' }, outcome: 'landed' }]],
    ['a push already in place', [{ write: { kind: 'push' }, outcome: 'already' }]],
    ['another write with an unknown outcome', [{ write: { kind: 'edit' }, outcome: 'unknown' }]],
  ])('keeps the files after %s', (_name, reports) => {
    expect(confirmVerificationFiles(listed, reports)).toEqual(listed);
  });

  test('reports the files unknown after a push with an unknown outcome', () => {
    const reports = [{ write: { kind: 'push' }, outcome: 'unknown' }];

    expect(confirmVerificationFiles(listed, reports)).toEqual({
      outcome: 'unknown',
      reason: 'the push may not have reached the branch',
    });
  });
});

describe('readVerificationFiles', () => {
  it.effect('returns no files when the diff touches only regular files', () =>
    Effect.gen(function* () {
      const repo = makeRepository();

      repo.runGit(['switch', '--quiet', '--create', 'feat/regular']);
      const head = repo.commitFile('src/app.ts', 'export const one = 1;\n', 'add app');

      const result = yield* compareWithMain(repo, head);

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

      const result = yield* compareWithMain(repo, head);

      expect(result).toEqual({
        outcome: 'checked',
        files: ['.github/workflows/ci.yml', 'knip.json', 'stomme.toml'],
      });
    }),
  );

  it.effect('reads the whole tree from a subfolder whatever the diff settings say', () =>
    Effect.gen(function* () {
      const repo = makeRepository();

      repo.runGit(['switch', '--quiet', '--create', 'feat/settings']);
      repo.commitFile('src/app.ts', 'export const one = 1;\n', 'add app');
      const head = repo.commitFile('stomme.toml', 'schema = 1\n', 'add stomme');
      repo.runGit(['config', 'diff.relative', 'true']);
      repo.runGit(['config', 'diff.orderFile', join(repo.folder, 'missing')]);

      const result = yield* compareWithMain(repo, head, runGitIn(join(repo.folder, 'src')));

      expect(result).toEqual({ outcome: 'checked', files: ['stomme.toml'] });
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

      const result = yield* compareWithMain(repo, head);

      expect(result).toEqual({
        outcome: 'checked',
        files: ['tests/laws/order.test.ts'],
      });
    }),
  );

  it.effect('reports unknown when GitHub has no base branch', () =>
    Effect.gen(function* () {
      const repo = makeRepository();
      const head = repo.runGit(['rev-parse', 'HEAD']).trim();
      const request = { base: 'gone', baseHead: undefined, head };
      const result = yield* readVerificationFiles(request).pipe(withGit(repo.runGit));

      expect(result).toEqual({ outcome: 'unknown', reason: 'GitHub has no branch gone' });
    }),
  );

  it.effect('reports unknown when Git cannot compare, and never lets Git fetch', () =>
    Effect.gen(function* () {
      const repo = makeRepository();
      const head = repo.runGit(['rev-parse', 'HEAD']).trim();
      const fetchSettings: (string | undefined)[] = [];

      const result = yield* readVerificationFiles({ base: 'main', baseHead: head, head }).pipe(
        withGit((gitArguments, environment) => {
          fetchSettings.push(environment?.['GIT_NO_LAZY_FETCH']);

          if (gitArguments.includes('diff-tree')) {
            throw new CommandFailureError('fatal: unable to read tree', 128);
          }

          return repo.runGit(gitArguments, environment);
        }),
      );

      expect(result).toEqual({ outcome: 'unknown', reason: 'fatal: unable to read tree' });
      expect(fetchSettings).toEqual(['1', '1', '1', '1']);
    }),
  );

  it.effect('reports unknown when head and base have no common ancestor', () =>
    Effect.gen(function* () {
      const repo = makeRepository();

      repo.runGit(['switch', '--quiet', '--orphan', 'feat/orphan']);
      const head = repo.commitFile('stomme.toml', 'schema = 1\n', 'orphan');

      const result = yield* compareWithMain(repo, head);

      expect(result).toEqual({
        outcome: 'unknown',
        reason: 'no merge base with main',
      });
    }),
  );

  it.effect('lists the files of every best merge base of a criss-cross history', () =>
    Effect.gen(function* () {
      const repo = makeRepository();

      repo.runGit(['switch', '--quiet', '--create', 'feat/criss-cross']);
      const featureSide = repo.commitFile('knip.json', '{}\n', 'add knip');
      repo.runGit(['switch', '--quiet', 'main']);
      const mainSide = repo.commitFile('stomme.toml', 'schema = 1\n', 'add stomme');
      repo.runGit(['merge', '--quiet', '--no-edit', featureSide]);
      repo.runGit(['switch', '--quiet', 'feat/criss-cross']);
      repo.runGit(['merge', '--quiet', '--no-edit', mainSide]);
      const head = repo.commitFile('CODEOWNERS', '* @owner\n', 'add codeowners');

      const result = yield* compareWithMain(repo, head);

      // Each best merge base lacks one side's file, so one base alone misses a file.
      expect(result).toEqual({
        outcome: 'checked',
        files: ['CODEOWNERS', 'knip.json', 'stomme.toml'],
      });
    }),
  );

  it.effect('reports unknown in a shallow clone', () =>
    Effect.gen(function* () {
      const repo = makeRepository();
      const head = repo.commitFile('stomme.toml', 'schema = 1\n', 'add stomme');
      const cloneFolder = makeTemporaryFolder('fyr-verification-shallow-');
      const source = `file://${repo.folder}`;

      repo.runGit(['clone', '--quiet', '--depth', '1', source, cloneFolder]);

      const request = { base: 'main', baseHead: head, head };
      const result = yield* readVerificationFiles(request).pipe(withGit(runGitIn(cloneFolder)));

      expect(result).toEqual({
        outcome: 'unknown',
        reason: 'this clone is shallow, so its merge base can be wrong',
      });
    }),
  );

  it.effect('compares the commits themselves whatever replacement refs say', () =>
    Effect.gen(function* () {
      const repo = makeRepository();

      repo.runGit(['switch', '--quiet', '--create', 'feat/replaced']);
      const regular = repo.commitFile('src/app.ts', 'export const one = 1;\n', 'add app');
      const head = repo.commitFile('stomme.toml', 'schema = 1\n', 'add stomme');
      repo.runGit(['replace', head, regular]);

      const result = yield* compareWithMain(repo, head);

      expect(result).toEqual({ outcome: 'checked', files: ['stomme.toml'] });
    }),
  );
});
