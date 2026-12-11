import { describe, expect, test } from 'vitest';

import { hideCredentials } from './text.ts';

describe('hideCredentials', () => {
  test('drops the user part of a URL, with its token', () => {
    const text = 'git push https://x-access-token:abc123@github.com/sQVe/fyr a:refs/heads/b';

    expect(hideCredentials(text)).toBe('git push https://github.com/sQVe/fyr a:refs/heads/b');
  });

  test.each(["pa'ss", 'pa"ss', 'pa@ss'])('drops a password of the form %s in full', (password) => {
    const text = `unable to access 'https://alice:${password}@example.test/'`;

    expect(hideCredentials(text)).toBe("unable to access 'https://example.test/'");
  });

  test.each([
    [
      'as an argument',
      'git push alice@github.com:sQVe/fyr.git a',
      'git push github.com:sQVe/fyr.git a',
    ],
    ['in quotes', "to 'alice@github.com:sQVe/fyr.git'", "to 'github.com:sQVe/fyr.git'"],
    ['with an @ in the user', 'alice@corp.test@host:fyr.git', 'host:fyr.git'],
    ['in a config key', 'by url.alice@host:.insteadof', 'by url.host:.insteadof'],
    [
      'with no path',
      'alice@github.com: Permission denied (publickey).',
      'github.com: Permission denied (publickey).',
    ],
  ])('drops the user of a URL without a scheme %s', (_name, text, shown) => {
    expect(hideCredentials(text)).toBe(shown);
  });

  test.each([
    'Ask alice@example.com about it.',
    'Ask alice@example.com/team:now about it.',
    'https://example.test/pkg@v1:2',
  ])('keeps the @ of %s', (text) => {
    expect(hideCredentials(text)).toBe(text);
  });

  test('leaves a URL with no user part as it is', () => {
    const text = 'git push https://github.com/sQVe/fyr a:refs/heads/b';

    expect(hideCredentials(text)).toBe(text);
  });
});
