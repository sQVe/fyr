import { describe, expect, test } from 'vitest';

import { repository } from '../../../../tests/pullRequestResponse.ts';
import { GhCommandError, readPermission } from './gh.ts';

const answer = (permission: string, roleName: string): string =>
  JSON.stringify({ permission, role_name: roleName, user: { login: 'octocat' } });

describe('readPermission', () => {
  test('counts the maintain role as write access to the named repository', () => {
    const calls: string[][] = [];

    const permission = readPermission(repository, 'octocat', (ghArguments) => {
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
    expect(readPermission(repository, 'octocat', () => answer(permission, roleName))).toBe(
      expected,
    );
  });

  test('reads a login that GitHub does not know as a user as other', () => {
    const permission = readPermission(repository, 'ghost-writer', () => {
      throw new GhCommandError({
        message: 'gh: ghost-writer is not a user (HTTP 404)',
        exitStatus: 1,
      });
    });

    expect(permission).toBe('other');
  });

  test('reads a permission that the signed-in account may not see as unknown', () => {
    const permission = readPermission(repository, 'octocat', () => {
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
      readPermission(repository, 'octocat', () => {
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
      readPermission(repository, 'octocat', () => {
        throw failure;
      }),
    ).toThrow(failure);
  });
});
