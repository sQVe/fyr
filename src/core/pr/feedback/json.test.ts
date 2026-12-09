import { describe, expect, test } from 'vitest';

import { readNumber } from './json.ts';

describe('readNumber', () => {
  test.each([1.5, Number.MAX_SAFE_INTEGER + 1])('rejects %s', (value) => {
    expect(() => readNumber(value, 'number')).toThrow(new Error('number is not a safe integer'));
  });
});
