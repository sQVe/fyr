import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { errorFields } from '../../../../tests/errorFields.ts';
import { failureFields } from '../../../../tests/ghFailure.ts';
import { withGh } from '../../../../tests/ghService.ts';
import { baseHead, earlierHead, repository } from '../../../../tests/pullRequestResponse.ts';
import { listBaseChanges, listBaseChangesSync } from './baseChanges.ts';
import type { BaseChanges } from './baseChanges.ts';
import { GhCommandError } from './process.ts';

const compare = (comparison: unknown): BaseChanges =>
  listBaseChangesSync(repository, earlierHead, baseHead, () => JSON.stringify(comparison));

const forwardCompare = ['api', `repos/sQVe/fyr/compare/${earlierHead}...${baseHead}?per_page=1`];

const backwardCompare = ['api', `repos/sQVe/fyr/compare/${baseHead}...${earlierHead}?per_page=1`];

const compareInTurn = (comparisons: unknown[]): { changes: BaseChanges; calls: string[][] } => {
  const calls: string[][] = [];
  const remaining = [...comparisons];

  const changes = listBaseChangesSync(repository, earlierHead, baseHead, (ghArguments) => {
    calls.push(ghArguments);

    const comparison = remaining.shift();

    if (comparison instanceof Error) {
      throw comparison;
    }

    return JSON.stringify(comparison);
  });

  return { changes, calls };
};

describe('listBaseChangesSync', () => {
  test.each(['ahead', 'identical'])(
    'asks gh once to compare two heads of the base branch when the new one is %s, with one commit a page',
    (status) => {
      const { calls } = compareInTurn([{ status, files: [] }]);

      expect(calls).toEqual([forwardCompare]);
    },
  );

  test('lists each file that changed between the heads, a renamed one under both of its names', () => {
    const files = compare({
      status: 'ahead',
      files: [
        { filename: 'src/cli.ts', status: 'modified' },
        { filename: 'docs/guide.md', previous_filename: 'docs/development.md', status: 'renamed' },
      ],
    });

    expect(files).toEqual({
      outcome: 'listed',
      files: ['src/cli.ts', 'docs/guide.md', 'docs/development.md'],
    });
  });

  test('lists no file when the heads differ in none', () => {
    expect(compare({ status: 'identical', files: [] })).toEqual({ outcome: 'listed', files: [] });
  });

  test.each(['behind', 'diverged'])(
    'also lists the files of the commits that the base branch lost when the new head is %s',
    (status) => {
      const { changes, calls } = compareInTurn([
        { status, files: [{ filename: 'src/cli.ts' }] },
        {
          status: 'ahead',
          files: [
            { filename: 'docs/guide.md', previous_filename: 'docs/development.md' },
            { filename: 'src/cli.ts' },
          ],
        },
      ]);

      expect(calls).toEqual([forwardCompare, backwardCompare]);

      expect(changes).toEqual({
        outcome: 'listed',
        files: ['src/cli.ts', 'docs/guide.md', 'docs/development.md'],
      });
    },
  );

  test('says that the files are unknown when gh exits with a status of its own', () => {
    const { changes } = compareInTurn([
      new GhCommandError({ message: 'gh: Not Found (HTTP 404)', exitStatus: 1 }),
    ]);

    expect(changes).toEqual({ outcome: 'unknown' });
  });

  test('says that the files are unknown when gh fails the compare of the commits that the base branch lost', () => {
    const { changes } = compareInTurn([
      { status: 'behind', files: [{ filename: 'src/cli.ts' }] },
      new GhCommandError({ message: 'gh: Not Found (HTTP 404)', exitStatus: 1 }),
    ]);

    expect(changes).toEqual({ outcome: 'unknown' });
  });

  test.each([
    { name: 'gh could not start', failure: new Error('gh could not start: spawn gh ENOENT') },
    {
      name: 'gh ended without an exit status',
      failure: new GhCommandError({ message: 'gh was killed', exitStatus: null }),
    },
  ])('passes on the failure when $name', ({ failure }) => {
    expect(() => compareInTurn([failure])).toThrow(failure);
  });

  test('says that the files are unknown when gh prints output that is not JSON', () => {
    const changes = listBaseChangesSync(repository, earlierHead, baseHead, () => 'Not Found');

    expect(changes).toEqual({ outcome: 'unknown' });
  });

  test.each([
    { name: 'a response that is not an object', comparison: ['src/cli.ts'] },
    { name: 'a response without files', comparison: { status: 'ahead', commits: [] } },
    { name: 'a response without a status', comparison: { files: [] } },
    { name: 'a status that it does not know', comparison: { status: 'unrelated', files: [] } },
    { name: 'a status in other letters', comparison: { status: 'Ahead', files: [] } },
    { name: 'a file without a name', comparison: { status: 'ahead', files: [{}] } },
    {
      name: 'an earlier name that is not a string',
      comparison: { status: 'ahead', files: [{ filename: 'src/cli.ts', previous_filename: null }] },
    },
  ])('says that the files are unknown when gh prints $name', ({ comparison }) => {
    expect(compare(comparison)).toEqual({ outcome: 'unknown' });
  });
});

const answerInTurn = (comparisons: unknown[], calls: string[][]) => {
  const remaining = [...comparisons];

  return withGh((ghArguments) => {
    calls.push(ghArguments);

    const comparison = remaining.shift();

    if (comparison instanceof Error) {
      throw comparison;
    }

    return typeof comparison === 'string' ? comparison : JSON.stringify(comparison);
  });
};

describe('listBaseChanges', () => {
  it.effect('compares once when the new head is ahead', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];
      const comparison = { status: 'ahead', files: [{ filename: 'src/cli.ts' }] };

      const changes = yield* listBaseChanges(repository, earlierHead, baseHead).pipe(
        answerInTurn([comparison], calls),
      );

      expect({ calls, changes }).toEqual({
        calls: [forwardCompare],
        changes: { outcome: 'listed', files: ['src/cli.ts'] },
      });
    }),
  );

  it.effect('also lists the files of the commits that the base branch lost', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const comparisons = [
        { status: 'diverged', files: [{ filename: 'src/cli.ts' }] },
        { status: 'ahead', files: [{ filename: 'docs/guide.md' }, { filename: 'src/cli.ts' }] },
      ];

      const changes = yield* listBaseChanges(repository, earlierHead, baseHead).pipe(
        answerInTurn(comparisons, calls),
      );

      expect({ calls, changes }).toEqual({
        calls: [forwardCompare, backwardCompare],
        changes: { outcome: 'listed', files: ['src/cli.ts', 'docs/guide.md'] },
      });
    }),
  );

  it.effect.each([
    {
      name: 'gh refuses the compare',
      comparisons: [new GhCommandError({ message: 'gh: Not Found (HTTP 404)', exitStatus: 1 })],
    },
    {
      name: 'gh refuses the compare of the lost commits',
      comparisons: [
        { status: 'behind', files: [] },
        new GhCommandError({ message: 'gh: Not Found (HTTP 404)', exitStatus: 1 }),
      ],
    },
    { name: 'gh prints output that is not JSON', comparisons: ['Not Found'] },
    { name: 'gh prints a status it does not know', comparisons: [{ status: 'x', files: [] }] },
    {
      name: 'the compare of the lost commits cannot be read',
      comparisons: [{ status: 'behind', files: [] }, { files: [] }],
    },
  ])('says that the files are unknown when $name', ({ comparisons }) =>
    Effect.gen(function* () {
      const changes = yield* listBaseChanges(repository, earlierHead, baseHead).pipe(
        answerInTurn(comparisons, []),
      );

      expect(changes).toEqual({ outcome: 'unknown' });
    }),
  );

  it.effect('fails when gh ended without an exit status', () =>
    Effect.gen(function* () {
      const killed = new GhCommandError({ message: 'gh was killed', exitStatus: null });

      const reading = listBaseChanges(repository, earlierHead, baseHead).pipe(
        answerInTurn([killed], []),
      );

      const failure = yield* failureFields(reading);

      expect(failure).toEqual(errorFields(killed));
    }),
  );
});
