import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { SecureRandom } from 'effect/crypto';
import { describe, expect } from 'vitest';

import { gitEnvironment, makeRebase, twoLines } from '../../../tests/rebaseRepository.ts';
import { makeFinding } from '../../../tests/reviewRepository.ts';
import { Git } from '../git.ts';
import { findMergeRefusal } from './merge.ts';
import type { MergeRange } from './merge.ts';
import type { CurrentRecord } from './record.ts';
import { writeRecord } from './store.ts';

// A branch of two commits, `oldOne` and `oldHead`, and the same two commits rebased onto a base
// that moved, `newOne` and `newHead`.
const makeRebasedBranch = () => {
  const rebase = makeRebase();
  const { repository, oldHead } = rebase;
  const readCommit = (name: string) => repository.runGit(['rev-parse', name]).trim();

  return {
    ...rebase,
    oldOne: readCommit(`${oldHead}^`),
    newOne: readCommit('HEAD^'),
    newHead: repository.head(),
    reviews: join(repository.folder, '.git', 'fyr', 'reviews'),
  };
};

type RebasedBranch = ReturnType<typeof makeRebasedBranch>;

const round = (
  base: string,
  head: string,
  changes: Partial<CurrentRecord> = {},
): CurrentRecord => ({
  version: 2,
  report: `${base}..${head}.md`,
  base,
  head,
  from: base,
  previous: null,
  status: 'complete',
  clean: true,
  independent: true,
  findings: [],
  verdicts: {},
  ...changes,
});

const checkRounds = (
  branch: RebasedBranch,
  rounds: readonly CurrentRecord[],
  range?: MergeRange,
) => {
  const { folder } = branch.repository;

  // A hook that runs the tests sets `GIT_` variables for its own repository.
  const environment = {
    ...gitEnvironment,
    GIT_DIR: undefined,
    GIT_WORK_TREE: undefined,
    GIT_INDEX_FILE: undefined,
    GIT_COMMON_DIR: undefined,
    GIT_OBJECT_DIRECTORY: undefined,
  };

  mkdirSync(branch.reviews, { recursive: true });

  const check = Effect.gen(function* () {
    for (const record of rounds) {
      writeFileSync(join(branch.reviews, record.report), '# Review\n');
      yield* writeRecord(branch.reviews, record);
    }

    const rebased = { base: branch.newBase, head: branch.newHead };

    return yield* findMergeRefusal(range ?? rebased);
  });

  return check.pipe(
    Effect.updateService(Git, (git) => ({
      run: (gitArguments) => git.run(['-C', folder, ...gitArguments], environment),
    })),
    Effect.provide(Layer.mergeAll(Git.layer, NodeFileSystem.layer, SecureRandom.layerWebCrypto)),
  );
};

describe('the merge check after a rebase', () => {
  it.effect('accepts a chain after a rebase that only moved the branch onto a new base', () =>
    Effect.gen(function* () {
      const branch = makeRebasedBranch();
      const { oldBase, oldOne, oldHead } = branch;
      const first = round(oldBase, oldOne);
      const next = round(oldBase, oldHead, { from: oldOne, previous: first.report });

      const refusal = yield* checkRounds(branch, [first, next]);

      expect(refusal).toBeUndefined();
    }),
  );

  it.effect('refuses a chain whose newest round lost independence after the same rebase', () =>
    Effect.gen(function* () {
      const branch = makeRebasedBranch();
      const { oldBase, oldOne, oldHead, newBase, newHead } = branch;
      const first = round(oldBase, oldOne);

      const next = round(oldBase, oldHead, {
        from: oldOne,
        previous: first.report,
        independent: false,
      });

      const refusal = yield* checkRounds(branch, [first, next]);

      expect(refusal).toEqual({
        tag: 'unreviewed-head',
        message: `no clean, complete, independent review record covers ${newBase}..${newHead}`,
      });
    }),
  );

  it.effect(
    'keeps a blocked finding that a round without independence settled before a rebase',
    () =>
      Effect.gen(function* () {
        const branch = makeRebasedBranch();
        const { oldBase, oldOne, oldHead, newBase, newHead } = branch;

        const first = round(oldBase, oldOne, {
          findings: [makeFinding('1')],
          verdicts: { '1': { verdict: 'blocked' } },
        });

        const next = round(oldBase, oldHead, {
          from: oldOne,
          previous: first.report,
          independent: false,
          verdicts: { '1': { verdict: 'fixed', commit: oldHead } },
        });

        const refusal = yield* checkRounds(branch, [first, next, round(newBase, newHead)]);

        expect(refusal).toEqual({ tag: 'blocked-finding', message: 'finding "1" is blocked' });
      }),
  );

  it.effect('refuses the head as unreviewed after a rebase that changed a commit', () =>
    Effect.gen(function* () {
      const branch = makeRebasedBranch();
      const { repository } = branch;

      writeFileSync(join(repository.folder, 'two.txt'), [...twoLines, 'more\n'].join(''));
      repository.runGit(['commit', '--quiet', '--all', '--amend', '--no-edit']);

      const refusal = yield* checkRounds(branch, [round(branch.oldBase, branch.oldHead)], {
        base: branch.newBase,
        head: repository.head(),
      });

      expect(refusal?.tag).toBe('unreviewed-head');
    }),
  );

  it.effect('accepts a finding fixed in a commit that the rebase replayed', () =>
    Effect.gen(function* () {
      const branch = makeRebasedBranch();
      const { oldBase, oldOne, oldHead } = branch;
      const first = round(oldBase, oldOne, { findings: [makeFinding('1')] });

      const next = round(oldBase, oldHead, {
        from: oldOne,
        previous: first.report,
        verdicts: { '1': { verdict: 'fixed', commit: oldHead } },
      });

      const refusal = yield* checkRounds(branch, [first, next]);

      expect(refusal).toBeUndefined();
    }),
  );

  it.effect('accepts such a finding when a new round after the rebase names the old one', () =>
    Effect.gen(function* () {
      const branch = makeRebasedBranch();
      const { oldBase, oldHead, newBase, newHead } = branch;

      const carried = round(oldBase, oldHead, {
        findings: [makeFinding('1')],
        verdicts: { '1': { verdict: 'fixed', commit: oldHead } },
      });

      const next = round(newBase, newHead, { previous: carried.report });
      const refusal = yield* checkRounds(branch, [carried, next]);

      expect(refusal).toBeUndefined();
    }),
  );

  it.effect(
    'counts a finding as untriaged when its fix is a commit the range no longer holds',
    () =>
      Effect.gen(function* () {
        const branch = makeRebasedBranch();
        const { repository, oldHead } = branch;

        repository.runGit(['switch', '--quiet', '--create', 'dropped', oldHead]);
        const dropped = repository.commit('fix.txt', 'fix\n', 'fix the finding');

        const refusal = yield* checkRounds(branch, [
          round(branch.oldBase, oldHead, {
            findings: [makeFinding('1')],
            verdicts: { '1': { verdict: 'fixed', commit: dropped } },
          }),
        ]);

        expect(refusal?.tag).toBe('untriaged-finding');
      }),
  );

  it.effect('counts a finding as untriaged when the repository lacks its fix commit', () =>
    Effect.gen(function* () {
      const branch = makeRebasedBranch();
      const verdicts = { '1': { verdict: 'fixed' as const, commit: 'f'.repeat(40) } };

      const refusal = yield* checkRounds(branch, [
        round(branch.oldBase, branch.oldHead, { findings: [makeFinding('1')], verdicts }),
      ]);

      expect(refusal?.tag).toBe('untriaged-finding');
    }),
  );

  it.effect('ignores a replacement ref that would make the head hold a fix commit', () =>
    Effect.gen(function* () {
      const branch = makeRebasedBranch();
      const { repository, newBase, newOne, newHead } = branch;

      repository.runGit(['switch', '--quiet', '--create', 'aside', newBase]);
      const fix = repository.commit('fix.txt', 'fix\n', 'fix the finding');
      repository.runGit(['replace', '--graft', newOne, newBase, fix]);

      const refusal = yield* checkRounds(branch, [
        round(newBase, newHead, {
          findings: [makeFinding('1')],
          verdicts: { '1': { verdict: 'fixed', commit: fix } },
        }),
      ]);

      expect(refusal?.message).toBe(
        `finding "1" was fixed in ${fix}, which ${newHead} does not hold`,
      );
    }),
  );

  it.effect('ignores a replacement ref that stands in for a missing commit', () =>
    Effect.gen(function* () {
      const branch = makeRebasedBranch();
      const { repository, newBase, newHead } = branch;
      const missing = 'f'.repeat(40);

      repository.runGit(['update-ref', `refs/replace/${missing}`, newHead]);

      const refusal = yield* checkRounds(branch, [], { base: newBase, head: missing });

      expect(refusal?.message).toBe(`the commit ${missing} is not in the local repository`);
    }),
  );

  it.effect('refuses a carried record whose chain misses a round', () =>
    Effect.gen(function* () {
      const branch = makeRebasedBranch();
      const { oldBase, oldOne, oldHead } = branch;

      const next = round(oldBase, oldHead, {
        from: oldOne,
        previous: round(oldBase, oldOne).report,
      });

      const refusal = yield* checkRounds(branch, [next]);

      expect(refusal?.tag).toBe('unreviewed-head');
    }),
  );

  it.effect('refuses an untriaged finding of the latest of two carried records', () =>
    Effect.gen(function* () {
      const branch = makeRebasedBranch();
      const { oldBase, oldHead } = branch;

      const earlier = round(oldBase, oldHead, { report: `${oldBase}..${oldHead}-2.md` });

      const latest = round(oldBase, oldHead, {
        report: `${oldBase}..${oldHead}-3.md`,
        findings: [makeFinding('1')],
      });

      const refusal = yield* checkRounds(branch, [earlier, latest]);

      expect(refusal?.tag).toBe('untriaged-finding');
    }),
  );

  it.effect('refuses a blocked finding that a preferred carried record would hide', () =>
    Effect.gen(function* () {
      const branch = makeRebasedBranch();
      const { oldBase, oldHead } = branch;

      const blocked = round(oldBase, oldHead, {
        findings: [makeFinding('1')],
        verdicts: { '1': { verdict: 'blocked' } },
      });

      const preferred = round(oldBase, oldHead, { report: `${oldBase}..${oldHead}-2.md` });

      const refusal = yield* checkRounds(branch, [blocked, preferred]);

      expect(refusal).toEqual({ tag: 'blocked-finding', message: 'finding "1" is blocked' });
    }),
  );

  it.effect('refuses with the reason of the preferred record among several that refuse', () =>
    Effect.gen(function* () {
      const branch = makeRebasedBranch();
      const { oldBase, oldHead } = branch;

      const earlier = round(oldBase, oldHead, {
        report: `${oldBase}..${oldHead}-2.md`,
        findings: [makeFinding('1')],
        verdicts: { '1': { verdict: 'blocked' } },
      });

      const latest = round(oldBase, oldHead, {
        report: `${oldBase}..${oldHead}-3.md`,
        findings: [makeFinding('2')],
      });

      const refusal = yield* checkRounds(branch, [earlier, latest]);

      expect(refusal?.message).toBe(
        'finding "2" has no verdict in a clean, independent round since the last round that lists it',
      );
    }),
  );

  it.effect('refuses a blocked finding of a carried record beside a clean round at the head', () =>
    Effect.gen(function* () {
      const branch = makeRebasedBranch();
      const { oldBase, oldHead, newBase, newHead } = branch;

      const carried = round(oldBase, oldHead, {
        findings: [makeFinding('1')],
        verdicts: { '1': { verdict: 'blocked' } },
      });

      const refusal = yield* checkRounds(branch, [carried, round(newBase, newHead)]);

      expect(refusal).toEqual({ tag: 'blocked-finding', message: 'finding "1" is blocked' });
    }),
  );

  it.effect('ignores a blocked finding of a round whose head the merged head does not hold', () =>
    Effect.gen(function* () {
      const branch = makeRebasedBranch();
      const { repository, newBase, newHead } = branch;

      repository.runGit(['switch', '--quiet', '--create', 'dropped', newHead]);
      const dropped = repository.commit('dropped.txt', 'dropped\n', 'drop later');

      const refusal = yield* checkRounds(branch, [
        round(newBase, dropped, {
          findings: [makeFinding('1')],
          verdicts: { '1': { verdict: 'blocked' } },
        }),
        round(newBase, newHead),
      ]);

      expect(refusal).toBeUndefined();
    }),
  );

  it.effect('carries a record over past records that name commits the repository lacks', () =>
    Effect.gen(function* () {
      const branch = makeRebasedBranch();
      const unknown = 'f'.repeat(40);

      const refusal = yield* checkRounds(branch, [
        round(unknown, branch.oldHead),
        round(branch.oldBase, unknown),
        round(branch.oldBase, branch.oldHead),
      ]);

      expect(refusal).toBeUndefined();
    }),
  );

  it.effect('carries over no record that is incomplete or not clean', () =>
    Effect.gen(function* () {
      const branch = makeRebasedBranch();
      const { oldBase, oldHead } = branch;

      const refusal = yield* checkRounds(branch, [
        round(oldBase, oldHead, { status: 'incomplete' }),
        round(oldBase, oldHead, { report: `${oldBase}..${oldHead}-2.md`, clean: false }),
      ]);

      expect(refusal?.tag).toBe('unreviewed-head');
    }),
  );
});
