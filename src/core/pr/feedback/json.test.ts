import { describe, expect, test } from 'vitest';

import { inputError, readNumber } from './json.ts';

describe('readNumber', () => {
  test.each([1.5, Number.MAX_SAFE_INTEGER + 1])('rejects %s', (value) => {
    expect(() => readNumber(value, 'number')).toThrow(inputError('number is not a safe integer'));
  });
});
