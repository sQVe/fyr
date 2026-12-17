import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { it } from '@effect/vitest';
import { Effect, Layer, Result } from 'effect';
import { SecureRandom } from 'effect/crypto';
import { describe, expect } from 'vitest';

import { gitEnvironment, runGitIn } from '../../../tests/rebaseRepository.ts';
import { makeFinding } from '../../../tests/reviewRepository.ts';
import { makeTemporaryFolder } from '../../../tests/temporaryFolders.ts';
import { Git } from '../git.ts';
import { Lock } from '../lock.ts';
import { recordReview, recordVerdicts, ReviewRefusedError } from './review.ts';
import type { ReviewServices } from './review.ts';

interface Repository {
  main: string;
  worktree: string;
  reviews: string;
}

// Git sets `GIT_` variables while a hook runs, and they would point every call at the repository
// of the hook.
const isolatedGit = {
  ...gitEnvironment,
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_COMMON_DIR: undefined,
  GIT_OBJECT_DIRECTORY: undefined,
};

const commitFile = (folder: string, file: string, message: string): string => {
  const runGit = runGitIn(folder);

  writeFileSync(join(folder, file), `${message}\n`);
  runGit(['add', file]);
  runGit(['commit', '--quiet', '-m', message]);

  return runGit(['rev-parse', 'HEAD']).trim();
};

// A repository with one commit on `main`, and a linked worktree of the branch `topic`.
const makeRepository = (): Repository => {
  const main = makeTemporaryFolder('fyr-review-');
  const worktree = join(makeTemporaryFolder('fyr-review-worktree-'), 'topic');

  runGitIn(main)(['init', '--quiet', '--initial-branch=main']);
  commitFile(main, 'base.txt', 'base');
  runGitIn(main)(['worktree', 'add', '--quiet', '-b', 'topic', worktree]);

  const reviews = join(main, '.git', 'fyr', 'reviews');

  mkdirSync(reviews, { recursive: true });

  return { main, worktree, reviews };
};

const writeReport = (repository: Repository, name: string): string => {
  const report = join(repository.reviews, name);

  writeFileSync(report, '# Review\n');

  return report;
};

// Runs `effect` with git in `folder`.
const inFolder =
  (folder: string) =>
  <Value, Failure>(effect: Effect.Effect<Value, Failure, ReviewServices>) =>
    effect.pipe(
      Effect.updateService(Git, (git) => ({
        run: (gitArguments, environment) =>
          git.run(['-C', folder, ...gitArguments], { ...environment, ...isolatedGit }),
      })),
      Effect.provide(
        Layer.mergeAll(
          Layer.provideMerge(Lock.layer, Layer.merge(Git.layer, NodeFileSystem.layer)),
          SecureRandom.layerWebCrypto,
        ),
      ),
    );

const refusedAtCheckout = Result.fail({ refusals: [{ tag: 'checkout-not-at-head' }] });

describe('review records in a real repository', () => {
  it.effect('records a round of a linked worktree in the folder that every worktree shares', () =>
    Effect.gen(function* () {
      const repository = makeRepository();
      const base = runGitIn(repository.worktree)(['rev-parse', 'HEAD']).trim();
      const head = commitFile(repository.worktree, 'one.txt', 'one');
      const report = writeReport(repository, `${base}..${head}.md`);

      const result = yield* recordReview({
        report,
        base: 'main',
        head: head.slice(0, 7),
        from: 'main',
        status: 'complete',
        independent: true,
        findings: [makeFinding('1')],
      }).pipe(inFolder(repository.worktree), Effect.result);

      expect(result).toMatchObject(
        Result.succeed({ base, head, from: base, previous: null, clean: true }),
      );
    }),
  );

  it.effect('records a round as not clean while the worktree holds an untracked file', () =>
    Effect.gen(function* () {
      const repository = makeRepository();
      const base = runGitIn(repository.worktree)(['rev-parse', 'HEAD']).trim();
      const head = commitFile(repository.worktree, 'one.txt', 'one');
      const report = writeReport(repository, `${base}..${head}-dirty.md`);

      writeFileSync(join(repository.worktree, 'notes.md'), 'notes\n');

      const record = yield* recordReview({
        report,
        base,
        head,
        from: base,
        status: 'complete',
        independent: true,
        findings: [],
      }).pipe(inFolder(repository.worktree));

      expect(record.clean).toBe(false);
    }),
  );

  it.effect('refuses a round while git assumes an edited file unchanged', () =>
    Effect.gen(function* () {
      const repository = makeRepository();
      const base = runGitIn(repository.worktree)(['rev-parse', 'HEAD']).trim();
      const head = commitFile(repository.worktree, 'one.txt', 'one');
      const report = writeReport(repository, `${base}..${head}.md`);

      runGitIn(repository.worktree)(['update-index', '--assume-unchanged', 'one.txt']);
      writeFileSync(join(repository.worktree, 'one.txt'), 'edited\n');

      const result = yield* recordReview({
        report,
        base,
        head,
        from: base,
        status: 'complete',
        independent: true,
        findings: [],
      }).pipe(inFolder(repository.worktree), Effect.result);

      expect(result).toMatchObject(refusedAtCheckout);
    }),
  );

  it.effect.each([
    { case: 'git skips an edited file', flag: '--skip-worktree', runIn: '.' },
    {
      case: 'git assumes an edited file above the folder fyr runs in unchanged',
      flag: '--assume-unchanged',
      runIn: 'sub',
    },
  ])('refuses a round while $case', ({ flag, runIn }) =>
    Effect.gen(function* () {
      const repository = makeRepository();
      const base = runGitIn(repository.worktree)(['rev-parse', 'HEAD']).trim();

      mkdirSync(join(repository.worktree, 'sub'));
      commitFile(repository.worktree, 'sub/two.txt', 'two');

      const head = commitFile(repository.worktree, 'one.txt', 'one');
      const report = writeReport(repository, `${base}..${head}.md`);

      runGitIn(repository.worktree)(['update-index', flag, 'one.txt']);
      writeFileSync(join(repository.worktree, 'one.txt'), 'edited\n');

      const result = yield* recordReview({
        report,
        base,
        head,
        from: base,
        status: 'complete',
        independent: true,
        findings: [],
      }).pipe(inFolder(join(repository.worktree, runIn)), Effect.result);

      expect(result).toMatchObject(refusedAtCheckout);
    }),
  );

  it.effect('refuses a round while a submodule that status ignores has a change', () =>
    Effect.gen(function* () {
      const repository = makeRepository();
      const submodule = makeTemporaryFolder('fyr-review-submodule-');
      const runGit = runGitIn(repository.worktree);

      runGitIn(submodule)(['init', '--quiet', '--initial-branch=main']);
      commitFile(submodule, 'part.txt', 'part');

      const base = runGit(['rev-parse', 'HEAD']).trim();

      runGit([
        '-c',
        'protocol.file.allow=always',
        'submodule',
        'add',
        '--quiet',
        submodule,
        'part',
      ]);

      runGit(['config', '--file', '.gitmodules', 'submodule.part.ignore', 'all']);
      runGit(['add', '.gitmodules']);
      runGit(['commit', '--quiet', '-m', 'add part']);

      const head = runGit(['rev-parse', 'HEAD']).trim();
      const report = writeReport(repository, `${base}..${head}.md`);

      writeFileSync(join(repository.worktree, 'part', 'part.txt'), 'changed\n');

      const result = yield* recordReview({
        report,
        base,
        head,
        from: base,
        status: 'complete',
        independent: true,
        findings: [],
      }).pipe(inFolder(repository.worktree), Effect.result);

      expect(runGit(['status', '--porcelain'])).toBe('');
      expect(result).toMatchObject(refusedAtCheckout);
    }),
  );

  it.effect('refuses a round when only a replacement ref matches the checkout', () =>
    Effect.gen(function* () {
      const repository = makeRepository();
      const runGit = runGitIn(repository.worktree);
      const base = runGit(['rev-parse', 'HEAD']).trim();
      const head = commitFile(repository.worktree, 'one.txt', 'one');
      const report = writeReport(repository, `${base}..${head}.md`);

      writeFileSync(join(repository.worktree, 'one.txt'), 'edited\n');
      runGit(['add', 'one.txt']);

      const tree = runGit(['write-tree']).trim();
      const replacement = runGit(['commit-tree', tree, '-p', base, '-m', 'one']).trim();

      runGit(['replace', head, replacement]);

      const result = yield* recordReview({
        report,
        base,
        head,
        from: base,
        status: 'complete',
        independent: true,
        findings: [],
      }).pipe(inFolder(repository.worktree), Effect.result);

      expect(runGit(['status', '--porcelain'])).toBe('');
      expect(result).toMatchObject(refusedAtCheckout);
    }),
  );

  it.effect.each([
    {
      case: 'a replacement ref',
      replace: (runGit: (gitArguments: string[]) => string, base: string, head: string) => {
        runGit(['replace', '--graft', base, head]);
      },
    },
    {
      case: 'a graft file',
      replace: (runGit: (gitArguments: string[]) => string, base: string, head: string) => {
        const gitFolder = runGit(['rev-parse', '--path-format=absolute', '--git-common-dir']);
        const info = join(gitFolder.trim(), 'info');

        mkdirSync(info, { recursive: true });
        writeFileSync(join(info, 'grafts'), `${base} ${head}\n`);
      },
    },
  ])('records a round as not clean when the clone has $case, which a plain read follows', (row) =>
    Effect.gen(function* () {
      const repository = makeRepository();
      const runGit = runGitIn(repository.worktree);
      const base = runGit(['rev-parse', 'HEAD']).trim();
      const head = commitFile(repository.worktree, 'one.txt', 'one');
      const report = writeReport(repository, `${base}..${head}.md`);
      const other = commitFile(repository.main, 'main.txt', 'move main');

      row.replace(runGit, other, head);

      const record = yield* recordReview({
        report,
        base,
        head,
        from: base,
        status: 'complete',
        independent: true,
        findings: [],
      }).pipe(inFolder(repository.worktree));

      expect(record.clean).toBe(false);
    }),
  );

  it.effect('refuses a base that only a replacement ref makes an ancestor', () =>
    Effect.gen(function* () {
      const repository = makeRepository();
      const runGit = runGitIn(repository.worktree);
      const initial = runGit(['rev-parse', 'HEAD']).trim();
      const head = commitFile(repository.worktree, 'one.txt', 'one');
      const side = commitFile(repository.main, 'main.txt', 'move main');
      const report = writeReport(repository, `${side}..${head}.md`);

      runGit(['replace', '--graft', head, initial, side]);

      const recording = recordReview({
        report,
        base: side,
        head,
        from: side,
        status: 'complete',
        independent: true,
        findings: [],
      }).pipe(inFolder(repository.worktree));

      const result = yield* Effect.result(recording);

      expect(result).toMatchObject(
        Result.fail({
          refusals: [{ tag: 'base-not-ancestor' }, { tag: 'from-not-ancestor' }],
        }),
      );
    }),
  );

  it.effect('refuses a fix commit that only a replacement ref puts on the branch', () =>
    Effect.gen(function* () {
      const repository = makeRepository();
      const runGit = runGitIn(repository.worktree);
      const base = runGit(['rev-parse', 'HEAD']).trim();
      const head = commitFile(repository.worktree, 'one.txt', 'one');
      const report = writeReport(repository, `${base}..${head}.md`);

      yield* recordReview({
        report,
        base,
        head,
        from: base,
        status: 'complete',
        independent: true,
        findings: [makeFinding('1')],
      }).pipe(inFolder(repository.worktree));

      const elsewhere = commitFile(repository.main, 'main.txt', 'move main');

      runGit(['replace', '--graft', head, base, elsewhere]);

      const recording = recordVerdicts({
        report,
        verdicts: { '1': { verdict: 'fixed', commit: elsewhere } },
      }).pipe(inFolder(repository.worktree));

      const result = yield* Effect.result(recording);

      expect(result).toMatchObject(Result.fail({ refusals: [{ tag: 'fixed-outside-range' }] }));
    }),
  );

  it.effect('refuses a revision that excludes a commit, though git verifies it', () =>
    Effect.gen(function* () {
      const repository = makeRepository();
      const base = runGitIn(repository.worktree)(['rev-parse', 'HEAD']).trim();
      const head = commitFile(repository.worktree, 'one.txt', 'one');
      const report = writeReport(repository, `${base}..${head}.md`);

      const recording = recordReview({
        report,
        base: `^${base}`,
        head,
        from: base,
        status: 'complete',
        independent: true,
        findings: [],
      }).pipe(inFolder(repository.worktree));

      const result = yield* Effect.result(recording);

      expect(result).toEqual(
        Result.fail(
          new ReviewRefusedError({
            refusals: [{ tag: 'unknown-commit', message: `--base "^${base}" names no commit` }],
          }),
        ),
      );
    }),
  );

  it.effect('takes a fix made after the round, and refuses a commit of another branch', () =>
    Effect.gen(function* () {
      const repository = makeRepository();
      const base = runGitIn(repository.worktree)(['rev-parse', 'HEAD']).trim();
      const head = commitFile(repository.worktree, 'one.txt', 'one');
      const report = writeReport(repository, `${base}..${head}.md`);

      yield* recordReview({
        report,
        base,
        head,
        from: base,
        status: 'complete',
        independent: true,
        findings: [makeFinding('1'), makeFinding('2')],
      }).pipe(inFolder(repository.worktree));

      const fix = commitFile(repository.worktree, 'fix.txt', 'fix one');
      const elsewhere = commitFile(repository.main, 'main.txt', 'move main');

      const recording = recordVerdicts({
        report,
        verdicts: {
          '1': { verdict: 'fixed', commit: fix },
          '2': { verdict: 'fixed', commit: elsewhere },
        },
      }).pipe(inFolder(repository.worktree));

      const result = yield* Effect.result(recording);

      expect(result).toEqual(
        Result.fail(
          new ReviewRefusedError({
            refusals: [
              {
                tag: 'fixed-outside-range',
                message: `the fixed commit ${elsewhere} of finding "2" is not in ${base}..HEAD`,
              },
            ],
          }),
        ),
      );

      const record = yield* recordVerdicts({
        report,
        verdicts: { '1': { verdict: 'fixed', commit: 'HEAD' } },
      }).pipe(inFolder(repository.worktree));

      expect(record.verdicts).toEqual({ '1': { verdict: 'fixed', commit: fix } });
    }),
  );
});
