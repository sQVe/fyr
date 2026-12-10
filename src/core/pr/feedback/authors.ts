import { Effect, Schema } from 'effect';

import { readPermission } from '../gh/gh.ts';
import type { Author, GhRead, Permission, Repository } from '../gh/gh.ts';

export type FindAuthorKind = (author: Author | undefined) => GhRead<AuthorKind>;

export const authorKindSchema = Schema.Literals(['bot', 'admin', 'write', 'other', 'unknown']);

type AuthorKind = typeof authorKindSchema.Type;

// Returns a function that names the kind of an author. It asks GitHub for the permission of a
// login once, so every comment of one author costs one call together. A deleted account has no
// login to ask about.
export const makeAuthorKinds = (repository: Repository): FindAuthorKind => {
  const permissions = new Map<string, Permission>();

  return (author) =>
    Effect.suspend(() => {
      if (author === undefined) {
        return Effect.succeed('other');
      }

      if (author.isBot) {
        return Effect.succeed('bot');
      }

      const known = permissions.get(author.login);

      if (known !== undefined) {
        return Effect.succeed(known);
      }

      return readPermission(repository, author.login).pipe(
        Effect.tap((permission) =>
          Effect.sync(() => {
            permissions.set(author.login, permission);
          }),
        ),
      );
    });
};
