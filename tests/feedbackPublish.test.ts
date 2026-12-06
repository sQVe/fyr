import { describe, expect, test } from 'vitest';

import { isReadCall } from './feedbackPublish.ts';

describe('isReadCall', () => {
  test('classifies REST calls by their explicit or default HTTP method', () => {
    const endpoint = 'repos/sQVe/fyr';

    const calls = [
      ['api', endpoint],
      ['api', endpoint, '--method', 'GET', '-f', 'page=1'],
      ['api', '-X', 'GET', endpoint, '-f', 'page=1'],
      ['api', endpoint, '--method', 'POST'],
      ['api', endpoint, '-X', 'POST'],
      ['api', endpoint, '-XDELETE'],
      ['api', endpoint, '-f', 'name=value'],
      ['api', endpoint, '-F', 'name=value'],
      ['api', endpoint, '--field', 'name=value'],
      ['api', endpoint, '--raw-field=name=value'],
      ['api', '--input', 'graphql', endpoint],
      ['pr', 'edit', '30'],
    ];

    expect(calls.map(isReadCall)).toEqual([
      true,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  test('classifies GraphQL queries as reads and mutations as writes', () => {
    const calls = [
      ['api', 'graphql', '-f', 'query=query { viewer { login } }'],
      ['api', '--method=POST', 'graphql', '-f', 'query={ viewer { login } }'],
      [
        'api',
        'graphql',
        '-f',
        'query=mutation { markFileAsViewed(input: {}) { clientMutationId } }',
      ],
      [
        'api',
        'graphql',
        '-f',
        'query=\n mutation { markFileAsViewed(input: {}) { clientMutationId } }',
      ],
      [
        'api',
        'graphql',
        '--raw-field=query=# operation\nmutation { markFileAsViewed(input: {}) { clientMutationId } }',
      ],
    ];

    expect(calls.map(isReadCall)).toEqual([true, true, false, false, false]);
  });

  test.each([
    'query A { x } mutation B { y }',
    '{ x } fragment Fields on Viewer { login } mutation B { y }',
    'query A($input: Input = { value: 1 }) { x } # the write follows\nmutation B { y }',
  ])('classifies a GraphQL document with a later mutation as a write: %s', (query) => {
    expect(isReadCall(['api', 'graphql', '-f', `query=${query}`, '-f', 'operationName=B'])).toBe(
      false,
    );
  });

  test.each([
    'query mutation { mutation }',
    '# mutation B { y }\n{ x }',
    '{ x(value: "} mutation B { y }") }',
    '{ x(value: """escaped \\""" and } mutation B { y }""") }',
  ])('classifies a GraphQL query with mutation text as a read: %s', (query) => {
    expect(isReadCall(['api', 'graphql', '-f', `query=${query}`])).toBe(true);
  });
});
