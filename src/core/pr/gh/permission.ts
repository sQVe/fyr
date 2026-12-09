import { Effect, Result, Schema } from 'effect';

import { httpStatusesOf } from './process.ts';
import type { GhCommandError } from './process.ts';
import type { Repository } from './repository.ts';
import { decodeGhResponse, runAndParse } from './response.ts';
import type { GhRead, GhResponseError } from './response.ts';

// `unknown` when the signed-in account may not read permissions, as without push access.
export type Permission = 'admin' | 'write' | 'other' | 'unknown';

// GitHub reports the maintain role as `write` and the triage role as `read` in `permission`.
const permissions = new Map<string, Permission>([
  ['admin', 'admin'],
  ['write', 'write'],
]);

const forbidden = 403;

const notFound = 404;

const decodePermission = decodeGhResponse(Schema.Struct({ permission: Schema.String }));

const askForPermission = (repository: Repository, login: string): string[] => [
  'api',
  `repos/${repository.owner}/${repository.name}/collaborators/${login}/permission`,
];

const parsePermission = (output: string): Result.Result<Permission, GhResponseError> =>
  Result.map(decodePermission(output), ({ permission }) => permissions.get(permission) ?? 'other');

// GitHub answers 404 for an author that is no user, such as an account from an import. It answers
// 403 to an account without push access to the repository, and also for a rate limit, which says
// nothing about the permission. Any other failure has no answer.
const answerFailure = (error: GhCommandError): Permission | undefined => {
  const statuses = httpStatusesOf(error);
  const isRateLimit = /rate limit/iu.test(error.message);

  if (statuses.includes(forbidden) && !isRateLimit) {
    return 'unknown';
  }

  if (statuses.includes(notFound)) {
    return 'other';
  }

  return undefined;
};

export const readPermission = (repository: Repository, login: string): GhRead<Permission> =>
  runAndParse(askForPermission(repository, login), parsePermission).pipe(
    Effect.catchTag('GhCommandError', (error) => {
      const answer = answerFailure(error);

      return answer === undefined ? Effect.fail(error) : Effect.succeed(answer);
    }),
  );
