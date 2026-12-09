import { describe, expect, test } from 'vitest';

import { readNumber } from './json.ts';

describe('readNumber', () => {
  test.each([1.5, Number.MAX_SAFE_INTEGER + 1])('rejects %s', (value) => {
    expect(() => readNumber({ number: value }, 'number')).toThrow(
      new Error("gh returned an unexpected response: 'number' is not a safe integer"),
    );
  });
});
