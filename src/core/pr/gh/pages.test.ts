import { it } from '@effect/vitest';
import { Effect, Option, Result, Schema } from 'effect';
import { describe, expect, test } from 'vitest';

import { withGh } from '../../../../tests/ghService.ts';
import { pageAnswer, readAllPages, readFirstPage } from './pages.ts';
import { decodeGhResponse, GhResponseError } from './response.ts';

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

const parseStringPage = decodeGhResponse(pageAnswer(Schema.String));
const askPage = (cursor: string | undefined) => ['api', cursor ?? 'first'];

describe('readAllPages', () => {
  it.effect('collects the entries of every page in order', () => {
    const pages = new Map([
      ['first', { pageInfo: { hasNextPage: true, endCursor: 'b' }, nodes: ['1', '2'] }],
      ['b', { pageInfo: { hasNextPage: true, endCursor: 'c' }, nodes: ['3'] }],
      ['c', { pageInfo: { hasNextPage: false, endCursor: null }, nodes: ['4'] }],
    ]);

    return Effect.gen(function* () {
      const nodes = yield* readAllPages(askPage, parseStringPage);

      expect(nodes).toEqual(['1', '2', '3', '4']);
    }).pipe(withGh((ghArguments) => JSON.stringify(pages.get(ghArguments[1] ?? ''))));
  });

  it.effect.each([
    { name: 'after one other', cycle: ['a', 'b'] },
    { name: 'after two others', cycle: ['a', 'b', 'c'] },
  ])('fails when gh names an earlier cursor $name', ({ cycle }) => {
    const asked: string[] = [];

    const links = cycle.map((cursor, index) => {
      const nextCursor = cycle[(index + 1) % cycle.length] ?? 'a';

      return [cursor, nextCursor] as const;
    });

    const cursors = new Map([['first', 'a'] as const, ...links]);

    const runGh = (ghArguments: string[]) => {
      const cursor = ghArguments[1] ?? '';

      asked.push(cursor);

      const endCursor = cursors.get(cursor) ?? null;

      return JSON.stringify({ pageInfo: { hasNextPage: true, endCursor }, nodes: [cursor] });
    };

    return Effect.gen(function* () {
      const failure = yield* Effect.flip(readAllPages(askPage, parseStringPage));
      const message = "gh returned the page cursor 'a' twice";

      expect({ failure, asked }).toEqual({
        failure: new GhResponseError({ message }),
        asked: ['first', ...cycle],
      });
    }).pipe(withGh(runGh));
  });

  it.effect('fails when gh names a cursor it named before, instead of asking again', () => {
    const asked: string[] = [];

    const runGh = (ghArguments: string[]) => {
      asked.push(ghArguments[1] ?? '');

      return JSON.stringify({ pageInfo: { hasNextPage: true, endCursor: 'same' }, nodes: ['1'] });
    };

    return Effect.gen(function* () {
      const failure = yield* Effect.flip(readAllPages(askPage, parseStringPage));
      const message = "gh returned the page cursor 'same' twice";

      expect({ failure, asked }).toEqual({
        failure: new GhResponseError({ message }),
        asked: ['first', 'same'],
      });
    }).pipe(withGh(runGh));
  });
});
