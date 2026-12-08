import { readResponse, readString } from './json.ts';
import { GhCommandError } from './process.ts';
import type { RunGh } from './process.ts';
import type { Repository } from './repository.ts';

// `unknown` when the signed-in account may not read permissions, as without push access.
export type Permission = 'admin' | 'write' | 'other' | 'unknown';

// GitHub reports the maintain role as `write` and the triage role as `read` in `permission`.
const permissions = new Map<string, Permission>([
  ['admin', 'admin'],
  ['write', 'write'],
]);

// GitHub answers 404 for an author that is no user, such as an account from an import.
const isUnknownUser = (error: unknown): boolean =>
  error instanceof GhCommandError && error.message.includes('(HTTP 404)');

// GitHub answers 403 to an account without push access to the repository. It also answers 403 for a
// rate limit, which says nothing about the permission.
const isHidden = (error: unknown): boolean => {
  const isRefused = error instanceof GhCommandError && error.message.includes('(HTTP 403)');
  const isRateLimit = error instanceof Error && /rate limit/iu.test(error.message);

  return isRefused && !isRateLimit;
};

export const readPermission = (repository: Repository, login: string, runGh: RunGh): Permission => {
  const path = `repos/${repository.owner}/${repository.name}/collaborators/${login}/permission`;

  try {
    const answer = readResponse(runGh(['api', path]));
    const reported = readString(answer, 'permission');

    return permissions.get(reported) ?? 'other';
  } catch (error) {
    if (isHidden(error)) {
      return 'unknown';
    }

    if (!isUnknownUser(error)) {
      throw error;
    }

    return 'other';
  }
};
