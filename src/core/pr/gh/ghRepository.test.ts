import { describe, expect, test } from 'vitest';

import { makeRepositoryResponse } from '../../../../tests/pullRequestResponse.ts';
import { findRepository } from './ghRepository.ts';

describe('findRepository', () => {
  test('asks gh once which repository it uses', () => {
    const calls: string[][] = [];

    findRepository((ghArguments) => {
      calls.push(ghArguments);

      return makeRepositoryResponse();
    });

    expect(calls).toEqual([
      [
        'api',
        'graphql',
        '-F',
        'owner={owner}',
        '-F',
        'name={repo}',
        '-f',
        [
          'query=query($owner: String!, $name: String!) {',
          '  repository(owner: $owner, name: $name) {',
          '    owner { login }',
          '    name',
          '  }',
          '}',
        ].join('\n'),
      ],
    ]);
  });

  test('returns the owner and the name as GitHub writes them', () => {
    const output = JSON.stringify({
      data: { repository: { owner: { login: 'sQVe' }, name: 'Fyr.next' } },
    });

    expect(findRepository(() => output)).toEqual({ owner: 'sQVe', name: 'Fyr.next' });
  });

  test.each([
    {
      name: 'no repository',
      data: { repository: null },
      message: "gh returned an unexpected response: 'repository' is not an object",
    },
    {
      name: 'a repository without an owner',
      data: { repository: { owner: null, name: 'fyr' } },
      message: "gh returned an unexpected response: 'owner' is not an object",
    },
    {
      name: 'an owner without a login',
      data: { repository: { owner: {}, name: 'fyr' } },
      message: "gh returned an unexpected response: 'login' is not a string",
    },
    {
      name: 'a repository without a name',
      data: { repository: { owner: { login: 'sQVe' } } },
      message: "gh returned an unexpected response: 'name' is not a string",
    },
  ])('refuses $name', ({ data, message }) => {
    expect(() => findRepository(() => JSON.stringify({ data }))).toThrow(new Error(message));
  });
});
