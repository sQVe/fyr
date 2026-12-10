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

  test('leaves a URL with no user part as it is', () => {
    const text = 'git push https://github.com/sQVe/fyr a:refs/heads/b';

    expect(hideCredentials(text)).toBe(text);
  });
});
