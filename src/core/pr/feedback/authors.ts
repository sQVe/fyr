import { readPermissionSync } from '../gh/gh.ts';
import type { Author, Permission, Repository, RunGh } from '../gh/gh.ts';

export type AuthorKind = 'bot' | Permission;

export type FindAuthorKind = (author: Author | undefined) => AuthorKind;

// Returns a function that names the kind of an author. It asks GitHub for the permission of a
// login once, so every comment of one author costs one call together. A deleted account has no
// login to ask about.
export const makeAuthorKinds = (repository: Repository, runGh: RunGh): FindAuthorKind => {
  const permissions = new Map<string, Permission>();

  return (author) => {
    if (author === undefined) {
      return 'other';
    }

    if (author.isBot) {
      return 'bot';
    }

    const known = permissions.get(author.login);

    if (known !== undefined) {
      return known;
    }

    const permission = readPermissionSync(repository, author.login, runGh);

    permissions.set(author.login, permission);

    return permission;
  };
};
