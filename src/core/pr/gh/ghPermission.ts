import { readResponse, readString } from './ghJson.ts';
import { GhExitError } from './ghProcess.ts';
import type { RunGh } from './ghProcess.ts';
import type { Repository } from './ghRepository.ts';

// `unknown` when the signed-in account may not read permissions, as without push access.
export type Permission = 'admin' | 'write' | 'other' | 'unknown';

// GitHub reports the maintain role as `write` and the triage role as `read` in `permission`.
const permissions = new Map<string, Permission>([
  ['admin', 'admin'],
  ['write', 'write'],
]);

// GitHub answers 404 for an author that is no user, such as an account from an import.
const isUnknownUser = (error: unknown): boolean =>
  error instanceof GhExitError && error.message.includes('(HTTP 404)');

// GitHub answers 403 to an account without push access to the repository.
const isHidden = (error: unknown): boolean =>
  error instanceof GhExitError && error.message.includes('(HTTP 403)');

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
