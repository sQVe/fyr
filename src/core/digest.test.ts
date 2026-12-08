import { describe, expect, test } from 'vitest';

import { findDigestProblem } from './digest.ts';

const problem = 'digest is not a SHA-256 digest of 64 lowercase hex digits';

describe('findDigestProblem', () => {
  test('accepts 64 lowercase hex digits', () => {
    expect(findDigestProblem('0123456789abcdef'.repeat(4), 'digest')).toBeUndefined();
  });

  test.each([
    ['63 digits', 'a'.repeat(63)],
    ['65 digits', 'a'.repeat(65)],
    ['upper case', 'A'.repeat(64)],
    ['a letter past f', `${'a'.repeat(63)}g`],
    ['a line feed after the digits', `${'a'.repeat(64)}\n`],
    ['no digits', ''],
  ])('rejects %s', (_case, digest) => {
    expect(findDigestProblem(digest, 'digest')).toBe(problem);
  });
});
