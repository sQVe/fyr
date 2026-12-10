import { describe, expect, test } from 'vitest';

import { hideCredentials } from './text.ts';

describe('hideCredentials', () => {
  test('drops the user part of a URL, with its token', () => {
    const text = 'git push https://x-access-token:abc123@github.com/sQVe/fyr a:refs/heads/b';

    expect(hideCredentials(text)).toBe('git push https://github.com/sQVe/fyr a:refs/heads/b');
  });

  test('leaves a URL with no user part as it is', () => {
    const text = 'git push https://github.com/sQVe/fyr a:refs/heads/b';

    expect(hideCredentials(text)).toBe(text);
  });
});
