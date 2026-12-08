import { Option, Result } from 'effect';
import { describe, expect, test } from 'vitest';

import { readFirstPage } from './pages.ts';
import { GhResponseError } from './response.ts';

describe('readFirstPage', () => {
  test('returns the entries of a list that fits on one page', () => {
    const list = { pageInfo: { hasNextPage: false }, nodes: ['a', 'b'] };

    expect(readFirstPage(list, 'reviews')).toEqual(Result.succeed(['a', 'b']));
  });

  test('fails on a list that goes on past its first page', () => {
    const list = { pageInfo: { hasNextPage: true }, nodes: ['a'] };

    const message =
      "gh returned more than 100 entries in 'reviews', and fyr reads only the first 100";

    const failure = Result.getFailure(readFirstPage(list, 'reviews'));

    expect(failure).toEqual(Option.some(new GhResponseError({ message })));
  });
});
