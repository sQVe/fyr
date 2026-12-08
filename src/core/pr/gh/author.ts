import { Schema } from 'effect';

export interface Author {
  login: string;
  isBot: boolean;
}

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
