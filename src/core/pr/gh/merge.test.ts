import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { withGh } from '../../../../tests/ghService.ts';
import { readMergeBase } from './merge.ts';

describe('readMergeBase', () => {
  it.effect('escapes the base and the head, so neither cuts the compare path', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const runGh = (ghArguments: string[]): string => {
        calls.push(ghArguments);

        return JSON.stringify({ merge_base_commit: { sha: 'a'.repeat(40) } });
      };

      const repository = { owner: 'sQVe', name: 'fyr' };

      yield* readMergeBase(repository, 'release/#1', 'topic?x').pipe(withGh(runGh));

      expect(calls).toEqual([
        ['api', 'repos/sQVe/fyr/compare/release%2F%231...topic%3Fx?per_page=1'],
      ]);
    }),
  );
});
