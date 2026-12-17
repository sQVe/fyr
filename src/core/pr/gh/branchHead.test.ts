import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { withGh } from '../../../../tests/ghService.ts';
import { readBranchHead } from './branchHead.ts';
import { GhResponseError } from './response.ts';

const answerRef = (ref: unknown): string => JSON.stringify({ data: { repository: { ref } } });

const upstream = { owner: 'sQVe', name: 'fyr' };

describe('readBranchHead', () => {
  it.effect('reads the commit of the branch of the repository and host that it is given', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const head = yield* readBranchHead('github.com', upstream, 'release/1').pipe(
        withGh((ghArguments) => {
          calls.push(ghArguments);

          return answerRef({ target: { oid: 'a'.repeat(40) } });
        }),
      );

      expect(head).toBe('a'.repeat(40));
      expect(calls).toHaveLength(1);

      expect(calls[0]?.slice(0, -1)).toEqual([
        'api',
        'graphql',
        '--hostname',
        'github.com',
        '-f',
        'owner=sQVe',
        '-f',
        'name=fyr',
        '-f',
        'ref=refs/heads/release/1',
        '-f',
      ]);

      expect(calls[0]?.at(-1)).toContain('ref(qualifiedName: $ref) { target { oid } }');
    }),
  );

  it.effect('reads no commit for a branch that GitHub does not have', () =>
    Effect.gen(function* () {
      expect(
        yield* readBranchHead('github.com', upstream, 'gone').pipe(withGh(() => answerRef(null))),
      ).toBeUndefined();
    }),
  );

  it.effect('reads a SHA-256 commit ID', () =>
    Effect.gen(function* () {
      const oid = 'b'.repeat(64);

      const head = yield* readBranchHead('github.com', upstream, 'main').pipe(
        withGh(() => answerRef({ target: { oid } })),
      );

      expect(head).toBe(oid);
    }),
  );

  it.effect.each([
    'main',
    'abc1234',
    'a',
    `x${'a'.repeat(40)}`,
    `${'a'.repeat(40)}x`,
    'z'.repeat(64),
  ])('refuses %s as a commit ID', (oid) =>
    Effect.gen(function* () {
      const answer = answerRef({ target: { oid } });
      const read = readBranchHead('github.com', upstream, 'main').pipe(withGh(() => answer));
      const error = yield* Effect.flip(read);

      expect(error).toBeInstanceOf(GhResponseError);
      expect(error.message).toContain('is not a full commit ID');
    }),
  );
});
