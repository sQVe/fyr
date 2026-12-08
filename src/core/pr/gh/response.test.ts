import { Option, Result, Schema } from 'effect';
import { describe, expect, test } from 'vitest';

import { errorFields } from '../../../../tests/errorFields.ts';
import { decodeGhResponse, GhResponseError, readFirstPage } from './response.ts';

const answer = Schema.Struct({
  data: Schema.Struct({
    nodes: Schema.Array(Schema.Struct({ name: Schema.String })),
  }),
});

const decodeAnswer = decodeGhResponse(answer);

describe('decodeGhResponse', () => {
  test('returns the value that the output holds', () => {
    const output = JSON.stringify({ data: { nodes: [{ name: 'Check', extra: 1 }] } });

    expect(decodeAnswer(output)).toEqual(Result.succeed({ data: { nodes: [{ name: 'Check' }] } }));
  });

  test.each([
    {
      name: 'output that is not JSON',
      output: 'not json',
      message: 'gh returned output that is not JSON',
    },
    {
      name: 'a JSON value that is not an object',
      output: '[]',
      message: 'gh returned an unexpected response: Expected object',
    },
    {
      name: 'a missing key',
      output: '{}',
      message: 'gh returned an unexpected response at data: Missing key',
    },
    {
      name: 'a value of the wrong type in a list',
      output: JSON.stringify({ data: { nodes: [{ name: 'Check' }, { name: 7 }] } }),
      message: 'gh returned an unexpected response at data.nodes[1].name: Expected string',
    },
  ])('fails on $name with the place of the problem', ({ output, message }) => {
    const failure = Result.getFailure(decodeAnswer(output));

    expect(failure.pipe(Option.map(errorFields))).toEqual(
      Option.some(errorFields(new GhResponseError({ message }))),
    );
  });
});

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

    expect(failure.pipe(Option.map(errorFields))).toEqual(
      Option.some(errorFields(new GhResponseError({ message }))),
    );
  });
});
