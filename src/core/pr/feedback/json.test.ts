import { Effect, Exit } from 'effect';
import { describe, expect, test } from 'vitest';

import { inputError, readInput, readNumber } from './json.ts';

describe('readNumber', () => {
  test.each([1.5, Number.MAX_SAFE_INTEGER + 1])('rejects %s', (value) => {
    expect(() => readNumber(value, 'number')).toThrow(inputError('number is not a safe integer'));
  });
});

describe('readInput', () => {
  test('fails with the refusal of the reader', () => {
    const refusal = inputError('the plan is not JSON');

    const exit = Effect.runSyncExit(
      readInput(() => {
        throw refusal;
      }),
    );

    expect(exit).toEqual(Exit.fail(refusal));
  });

  test('dies on any other throw of the reader', () => {
    const bug = new Error('a bug');

    const exit = Effect.runSyncExit(
      readInput(() => {
        throw bug;
      }),
    );

    expect(exit).toEqual(Exit.die(bug));
  });
});
