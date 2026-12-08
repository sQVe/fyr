import { Effect, Result, Schema } from 'effect';

import { httpStatusOf, runOnRunGh } from './process.ts';
import type { Gh, GhCommandError, RunGh } from './process.ts';
import type { Repository } from './repository.ts';
import { decodeGhResponse, runAndParse } from './response.ts';
import type { GhResponseError } from './response.ts';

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
  const status = httpStatusOf(error);

  if (status === notFound) {
    return 'other';
  }

  const isRateLimit = /rate limit/iu.test(error.message);

  if (status === forbidden && !isRateLimit) {
    return 'unknown';
  }

  return undefined;
};

export const readPermission = (
  repository: Repository,
  login: string,
): Effect.Effect<Permission, GhCommandError | GhResponseError, Gh> =>
  runAndParse(askForPermission(repository, login), parsePermission).pipe(
    Effect.catchTag('GhCommandError', (error) => {
      const answer = answerFailure(error);

      return answer === undefined ? Effect.fail(error) : Effect.succeed(answer);
    }),
  );

export const readPermissionSync = (
  repository: Repository,
  login: string,
  runGh: RunGh,
): Permission => runOnRunGh(readPermission(repository, login), runGh);
