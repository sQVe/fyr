import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { failureOf } from '../../../../tests/ghFailure.ts';
import { withGh } from '../../../../tests/ghService.ts';
import { makeRepositoryResponse } from '../../../../tests/pullRequestResponse.ts';
import { findRepository, findRepositorySync, readCurrentRepository } from './repository.ts';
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

  it.effect('fails when the response holds no data', () =>
    Effect.gen(function* () {
      const failure = yield* failureOf(findRepository.pipe(withGh(() => '{}')));
      const message = 'gh returned an unexpected response at data: Missing key';

      expect(failure).toEqual(new GhResponseError({ message }));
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
      const failure = yield* failureOf(reading);

      expect(failure).toEqual(new GhResponseError({ message }));
    }),
  );
});

describe('findRepositorySync', () => {
  test('reads through `runGh` what the Gh service reads', () => {
    expect(findRepositorySync(makeRepositoryResponse)).toEqual({ owner: 'sQVe', name: 'fyr' });
  });
});

const makeCurrentRepositoryResponse = (defaultBranchRef: { name: string } | null): string =>
  JSON.stringify({ data: { repository: { nameWithOwner: 'sQVe/fyr', defaultBranchRef } } });

describe('readCurrentRepository', () => {
  it.effect('asks gh for the name and the default branch of the repository it uses', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const current = yield* readCurrentRepository.pipe(
        withGh((ghArguments) => {
          calls.push(ghArguments);

          return makeCurrentRepositoryResponse({ name: 'trunk' });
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
          expect.stringMatching(/nameWithOwner\s+defaultBranchRef \{ name \}/u),
        ],
      ]);

      expect(current).toEqual({ nameWithOwner: 'sQVe/fyr', defaultBranch: 'trunk' });
    }),
  );

  it.effect('reads a repository without commits as one without a default branch', () =>
    Effect.gen(function* () {
      const current = yield* readCurrentRepository.pipe(
        withGh(() => makeCurrentRepositoryResponse(null)),
      );

      expect(current).toEqual({ nameWithOwner: 'sQVe/fyr', defaultBranch: undefined });
    }),
  );

  it.effect('fails with the problem when the response holds no repository name', () =>
    Effect.gen(function* () {
      const reading = readCurrentRepository.pipe(
        withGh(() => JSON.stringify({ data: { repository: { defaultBranchRef: null } } })),
      );

      const failure = yield* Effect.flip(reading);

      expect(failure).toBeInstanceOf(GhResponseError);
      expect(failure.message).toMatch(/nameWithOwner/u);
    }),
  );
});
