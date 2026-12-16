import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { withGh } from '../../../../tests/ghService.ts';
import { readBranchHead } from './branchHead.ts';

const answerRef = (ref: unknown): string => JSON.stringify({ data: { repository: { ref } } });

describe('readBranchHead', () => {
  it.effect('reads the commit of the branch that it is given', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const head = yield* readBranchHead('release/1').pipe(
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
        '-F',
        'owner={owner}',
        '-F',
        'name={repo}',
        '-f',
        'ref=refs/heads/release/1',
        '-f',
      ]);

      expect(calls[0]?.at(-1)).toContain('ref(qualifiedName: $ref) { target { oid } }');
    }),
  );

  it.effect('reads no commit for a branch that GitHub does not have', () =>
    Effect.gen(function* () {
      expect(yield* readBranchHead('gone').pipe(withGh(() => answerRef(null)))).toBeUndefined();
    }),
  );
});
