import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { withGh } from '../../../../tests/ghService.ts';
import { makeHeadsAnswer } from '../../../../tests/pullRequestResponse.ts';
import { readHeadPullRequests } from './headPullRequests.ts';

describe('readHeadPullRequests', () => {
  it.effect('asks for the pull requests of the branch that it is given, as text', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      yield* readHeadPullRequests('@feat/a+b').pipe(
        withGh((ghArguments) => {
          calls.push(ghArguments);

          return makeHeadsAnswer([]);
        }),
      );

      expect(calls[0]?.slice(6, 8)).toEqual(['-f', 'branch=@feat/a+b']);
    }),
  );
});
