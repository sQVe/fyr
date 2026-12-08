import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { failureOf } from '../../../../tests/ghFailure.ts';
import { withGh } from '../../../../tests/ghService.ts';
import { repository } from '../../../../tests/pullRequestResponse.ts';
import { readPermission, readPermissionSync } from './permission.ts';
import { GhCommandError } from './process.ts';
import { GhResponseError } from './response.ts';

const answer = (permission: string, roleName: string): string =>
  JSON.stringify({ permission, role_name: roleName, user: { login: 'octocat' } });

describe('readPermissionSync', () => {
  test('counts the maintain role as write access to the named repository', () => {
    const calls: string[][] = [];

    const permission = readPermissionSync(repository, 'octocat', (ghArguments) => {
      calls.push(ghArguments);

      return answer('write', 'maintain');
    });

    expect({ calls, permission }).toEqual({
      calls: [['api', 'repos/sQVe/fyr/collaborators/octocat/permission']],
      permission: 'write',
    });
  });
});

const failWith = (message: string) => (): string => {
  throw new GhCommandError({ message, exitStatus: 1 });
};

const endedBySignal = (): string => {
  throw new GhCommandError({ message: 'gh: not a user (HTTP 404)', exitStatus: null });
};

describe('readPermission', () => {
  it.effect('asks gh for the permission of the login in the named repository', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const permission = yield* readPermission(repository, 'octocat').pipe(
        withGh((ghArguments) => {
          calls.push(ghArguments);

          return answer('admin', 'admin');
        }),
      );

      expect({ calls, permission }).toEqual({
        calls: [['api', 'repos/sQVe/fyr/collaborators/octocat/permission']],
        permission: 'admin',
      });
    }),
  );

  it.effect.each([
    { permission: 'admin', roleName: 'admin', expected: 'admin' },
    { permission: 'write', roleName: 'write', expected: 'write' },
    { permission: 'read', roleName: 'triage', expected: 'other' },
    { permission: 'read', roleName: 'read', expected: 'other' },
    { permission: 'none', roleName: '', expected: 'other' },
  ])(
    'reads the permission $permission with the role $roleName as $expected',
    ({ permission, roleName, expected }) =>
      Effect.gen(function* () {
        const reading = readPermission(repository, 'octocat').pipe(
          withGh(() => answer(permission, roleName)),
        );

        expect(yield* reading).toBe(expected);
      }),
  );

  it.effect.each([
    {
      name: 'a login that is no user',
      message: 'gh: ghost-writer is not a user (HTTP 404)',
      expected: 'other',
    },
    {
      name: 'a permission it may not see',
      message: 'gh: Must have push access (HTTP 403)',
      expected: 'unknown',
    },
    {
      name: 'a permission it may not see, with a login that is no user',
      message: 'gh: Must have push access (HTTP 403); not a user (HTTP 404)',
      expected: 'unknown',
    },
    {
      name: 'a login that is no user, after another status',
      message: 'gh: upstream reported (HTTP 502); ghost-writer is not a user (HTTP 404)',
      expected: 'other',
    },
  ])('reads $name as an answer', ({ message, expected }) =>
    Effect.gen(function* () {
      const reading = readPermission(repository, 'octocat').pipe(withGh(failWith(message)));

      expect(yield* reading).toBe(expected);
    }),
  );

  it.effect('reads a login that is no user as an answer when a signal ended gh after it', () =>
    Effect.gen(function* () {
      const permission = yield* readPermission(repository, 'octocat').pipe(withGh(endedBySignal));

      expect(permission).toBe('other');
    }),
  );

  it.effect('fails on a rate limit, which GitHub also answers with 403', () =>
    Effect.gen(function* () {
      const message = 'gh: API rate limit exceeded for user ID 1. (HTTP 403)';
      const reading = readPermission(repository, 'octocat').pipe(withGh(failWith(message)));
      const failure = yield* failureOf(reading);

      expect(failure).toEqual(new GhCommandError({ message, exitStatus: 1 }));
    }),
  );

  it.effect('fails on any other failure of gh', () =>
    Effect.gen(function* () {
      const message = 'gh: Bad credentials (HTTP 401)';
      const reading = readPermission(repository, 'octocat').pipe(withGh(failWith(message)));
      const failure = yield* failureOf(reading);

      expect(failure).toEqual(new GhCommandError({ message, exitStatus: 1 }));
    }),
  );

  it.effect('fails on an answer without a permission', () =>
    Effect.gen(function* () {
      const reading = readPermission(repository, 'octocat').pipe(withGh(() => '{}'));
      const failure = yield* failureOf(reading);
      const message = 'gh returned an unexpected response at permission: Missing key';

      expect(failure).toEqual(new GhResponseError({ message }));
    }),
  );
});
