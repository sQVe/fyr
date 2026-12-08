import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { errorFields } from '../../../../tests/errorFields.ts';
import { failureFields } from '../../../../tests/ghFailure.ts';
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

  test.each([
    ['admin', 'admin', 'admin'],
    ['write', 'write', 'write'],
    ['read', 'triage', 'other'],
    ['read', 'read', 'other'],
    ['none', '', 'other'],
  ])('reads the permission %s with the role %s as %s', (permission, roleName, expected) => {
    expect(readPermissionSync(repository, 'octocat', () => answer(permission, roleName))).toBe(
      expected,
    );
  });

  test('reads a login that GitHub does not know as a user as other', () => {
    const permission = readPermissionSync(repository, 'ghost-writer', () => {
      throw new GhCommandError({
        message: 'gh: ghost-writer is not a user (HTTP 404)',
        exitStatus: 1,
      });
    });

    expect(permission).toBe('other');
  });

  test('reads a permission that the signed-in account may not see as unknown', () => {
    const permission = readPermissionSync(repository, 'octocat', () => {
      throw new GhCommandError({
        message: 'gh: Must have push access to view collaborator permission. (HTTP 403)',
        exitStatus: 1,
      });
    });

    expect(permission).toBe('unknown');
  });

  test('passes on a rate limit, which GitHub also answers with 403', () => {
    const failure = new GhCommandError({
      message: 'gh: API rate limit exceeded for user ID 1. (HTTP 403)',
      exitStatus: 1,
    });

    expect(() =>
      readPermissionSync(repository, 'octocat', () => {
        throw failure;
      }),
    ).toThrow(failure);
  });

  test('passes on any other failure of gh', () => {
    const failure = new GhCommandError({
      message: 'gh: Bad credentials (HTTP 401)',
      exitStatus: 1,
    });

    expect(() =>
      readPermissionSync(repository, 'octocat', () => {
        throw failure;
      }),
    ).toThrow(failure);
  });
});

const failWith = (message: string) => (): string => {
  throw new GhCommandError({ message, exitStatus: 1 });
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
  ])('reads $name as an answer', ({ message, expected }) =>
    Effect.gen(function* () {
      const reading = readPermission(repository, 'octocat').pipe(withGh(failWith(message)));

      expect(yield* reading).toBe(expected);
    }),
  );

  it.effect('fails on a rate limit, which GitHub also answers with 403', () =>
    Effect.gen(function* () {
      const message = 'gh: API rate limit exceeded for user ID 1. (HTTP 403)';
      const reading = readPermission(repository, 'octocat').pipe(withGh(failWith(message)));
      const failure = yield* failureFields(reading);

      expect(failure).toEqual(errorFields(new GhCommandError({ message, exitStatus: 1 })));
    }),
  );

  it.effect('fails on an answer without a permission', () =>
    Effect.gen(function* () {
      const reading = readPermission(repository, 'octocat').pipe(withGh(() => '{}'));
      const failure = yield* failureFields(reading);
      const message = 'gh returned an unexpected response at permission: Missing key';

      expect(failure).toEqual(errorFields(new GhResponseError({ message })));
    }),
  );
});
