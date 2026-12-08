import { Schema } from 'effect';

import { readOptionalRecord, readString } from './json.ts';
import type { JsonRecord } from './json.ts';

export interface Author {
  login: string;
  isBot: boolean;
}

// GitHub returns no author for a deleted account.
export const readAuthor = (owner: JsonRecord): Author | undefined => {
  const author = readOptionalRecord(owner, 'author');

  if (author === undefined) {
    return undefined;
  }

  return {
    login: readString(author, 'login'),
    isBot: readString(author, '__typename') === 'Bot',
  };
};

export const authorAnswer = Schema.NullOr(
  Schema.Struct({ __typename: Schema.String, login: Schema.String }),
);

// GitHub returns no author for a deleted account.
export const toAuthor = (author: typeof authorAnswer.Type): Author | undefined => {
  if (author === null) {
    return undefined;
  }

  const { __typename: kind, login } = author;

  return { login, isBot: kind === 'Bot' };
};
