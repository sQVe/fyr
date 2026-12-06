import { readOptionalRecord, readString } from './ghJson.ts';
import type { JsonRecord } from './ghJson.ts';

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
