import { it } from '@effect/vitest';
import { Effect, Exit, Result } from 'effect';
import { describe, expect, test } from 'vitest';

import { failureOf } from '../../../../tests/ghFailure.ts';
import { withGh } from '../../../../tests/ghService.ts';
import { baseHead, earlierHead, repository } from '../../../../tests/pullRequestResponse.ts';
import { listBaseChanges, listBaseChangesSync } from './baseChanges.ts';
import { GhCommandError } from './process.ts';

const forwardCompare = ['api', `repos/sQVe/fyr/compare/${earlierHead}...${baseHead}?per_page=1`];

const backwardCompare = ['api', `repos/sQVe/fyr/compare/${baseHead}...${earlierHead}?per_page=1`];

// Lists the base changes with a gh that answers each compare in turn: it throws an error, prints a
// string as it is, and prints any other value as JSON.
const listInTurn = (comparisons: unknown[]) => {
  const calls: string[][] = [];
  const remaining = [...comparisons];

  const listing = listBaseChanges(repository, earlierHead, baseHead).pipe(
    withGh((ghArguments) => {
      calls.push(ghArguments);

      const comparison = remaining.shift();

      if (comparison instanceof Error) {
        throw comparison;
      }

      return typeof comparison === 'string' ? comparison : JSON.stringify(comparison);
    }),
  );

  return listing.pipe(Effect.map((changes) => ({ calls, changes })));
};

describe('listBaseChanges', () => {
  it.effect.each(['ahead', 'identical'])(
    'asks gh once to compare two heads of the base branch when the new one is %s, with one commit a page',
    (status) =>
      Effect.gen(function* () {
        const { calls } = yield* listInTurn([{ status, files: [] }]);

        expect(calls).toEqual([forwardCompare]);
      }),
  );

  it.effect(
    'lists each file that changed between the heads, a renamed one under both of its names',
    () =>
      Effect.gen(function* () {
        const { changes } = yield* listInTurn([
          {
            status: 'ahead',
            files: [
              { filename: 'src/cli.ts', status: 'modified' },
              {
                filename: 'docs/guide.md',
                previous_filename: 'docs/development.md',
                status: 'renamed',
              },
            ],
          },
        ]);

        expect(changes).toEqual({
          outcome: 'listed',
          files: ['src/cli.ts', 'docs/guide.md', 'docs/development.md'],
        });
      }),
  );

  it.effect('lists no file when the heads differ in none', () =>
    Effect.gen(function* () {
      const { changes } = yield* listInTurn([{ status: 'identical', files: [] }]);

      expect(changes).toEqual({ outcome: 'listed', files: [] });
    }),
  );

  it.effect.each(['behind', 'diverged'])(
    'also lists the files of the commits that the base branch lost when the new head is %s',
    (status) =>
      Effect.gen(function* () {
        const listed = yield* listInTurn([
          { status, files: [{ filename: 'src/cli.ts' }] },
          {
            status: 'ahead',
            files: [
              { filename: 'docs/guide.md', previous_filename: 'docs/development.md' },
              { filename: 'src/cli.ts' },
            ],
          },
        ]);

        expect(listed).toEqual({
          calls: [forwardCompare, backwardCompare],
          changes: {
            outcome: 'listed',
            files: ['src/cli.ts', 'docs/guide.md', 'docs/development.md'],
          },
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
        { status: 'behind', files: [{ filename: 'src/cli.ts' }] },
        new GhCommandError({ message: 'gh: Not Found (HTTP 404)', exitStatus: 1 }),
      ],
    },
    { name: 'gh prints output that is not JSON', comparisons: ['Not Found'] },
    { name: 'gh prints a response that is not an object', comparisons: [['src/cli.ts']] },
    {
      name: 'gh prints a response without files',
      comparisons: [{ status: 'ahead', commits: [] }],
    },
    { name: 'gh prints a response without a status', comparisons: [{ files: [] }] },
    {
      name: 'gh prints a status that it does not know',
      comparisons: [{ status: 'unrelated', files: [] }],
    },
    { name: 'gh prints a status in other letters', comparisons: [{ status: 'Ahead', files: [] }] },
    { name: 'gh prints a file without a name', comparisons: [{ status: 'ahead', files: [{}] }] },
    {
      name: 'gh prints an earlier name that is not a string',
      comparisons: [
        { status: 'ahead', files: [{ filename: 'src/cli.ts', previous_filename: null }] },
      ],
    },
    {
      name: 'the compare of the lost commits cannot be read',
      comparisons: [{ status: 'behind', files: [] }, { files: [] }],
    },
  ])('says that the files are unknown when $name', ({ comparisons }) =>
    Effect.gen(function* () {
      const { changes } = yield* listInTurn(comparisons);

      expect(changes).toEqual({ outcome: 'unknown' });
    }),
  );

  it.effect('fails when gh ended without an exit status', () =>
    Effect.gen(function* () {
      const killed = new GhCommandError({ message: 'gh was killed', exitStatus: null });
      const failure = yield* failureOf(listInTurn([killed]));

      expect(failure).toEqual(killed);
    }),
  );

  it.effect('dies on a throw that is no gh failure', () =>
    Effect.gen(function* () {
      const bug = new TypeError('cannot read properties of undefined');
      const exit = yield* Effect.exit(listInTurn([bug]));

      expect(Exit.findDefect(exit)).toEqual(Result.succeed(bug));
    }),
  );
});

describe('listBaseChangesSync', () => {
  test('lists the base changes through runGh', () => {
    const calls: string[][] = [];

    const changes = listBaseChangesSync(repository, earlierHead, baseHead, (ghArguments) => {
      calls.push(ghArguments);

      return JSON.stringify({ status: 'ahead', files: [{ filename: 'src/cli.ts' }] });
    });

    expect({ calls, changes }).toEqual({
      calls: [forwardCompare],
      changes: { outcome: 'listed', files: ['src/cli.ts'] },
    });
  });
});
