import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { errorFields } from '../../../../tests/errorFields.ts';
import { failureFields } from '../../../../tests/ghFailure.ts';
import { withGh } from '../../../../tests/ghService.ts';
import { makeRepositoryResponse } from '../../../../tests/pullRequestResponse.ts';
import { findRepository, findRepositorySync } from './repository.ts';
import { GhResponseError } from './response.ts';

describe('findRepository', () => {
  it.effect('asks gh once which repository it uses', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      yield* findRepository.pipe(
        withGh((ghArguments) => {
          calls.push(ghArguments);

          return makeRepositoryResponse();
        }),
      );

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
    }),
  );

  it.effect('returns the owner and the name as GitHub writes them', () =>
    Effect.gen(function* () {
      const output = JSON.stringify({
        data: { repository: { owner: { login: 'sQVe' }, name: 'Fyr.next' } },
      });

      const repository = yield* findRepository.pipe(withGh(() => output));

      expect(repository).toEqual({ owner: 'sQVe', name: 'Fyr.next' });
    }),
  );

  it.effect.each([
    {
      name: 'no repository',
      data: { repository: null },
      message: 'gh returned an unexpected response at data.repository: Expected object',
    },
    {
      name: 'a repository without an owner',
      data: { repository: { owner: null, name: 'fyr' } },
      message: 'gh returned an unexpected response at data.repository.owner: Expected object',
    },
    {
      name: 'an owner without a login',
      data: { repository: { owner: {}, name: 'fyr' } },
      message: 'gh returned an unexpected response at data.repository.owner.login: Missing key',
    },
    {
      name: 'a repository without a name',
      data: { repository: { owner: { login: 'sQVe' } } },
      message: 'gh returned an unexpected response at data.repository.name: Missing key',
    },
  ])('fails on $name', ({ data, message }) =>
    Effect.gen(function* () {
      const reading = findRepository.pipe(withGh(() => JSON.stringify({ data })));
      const failure = yield* failureFields(reading);

      expect(failure).toEqual(errorFields(new GhResponseError({ message })));
    }),
  );
});

describe('findRepositorySync', () => {
  test('reads through `runGh` what the Gh service reads', () => {
    expect(findRepositorySync(makeRepositoryResponse)).toEqual({ owner: 'sQVe', name: 'fyr' });
  });

  test('throws the problem when the response is not a repository', () => {
    const message = 'gh returned an unexpected response at data: Missing key';

    expect(() => findRepositorySync(() => '{}')).toThrow(new GhResponseError({ message }));
  });
});
