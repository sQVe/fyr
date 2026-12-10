import { Effect, Exit, Schema } from 'effect';
import { describe, expect, test } from 'vitest';

import { decodeVersionedJson, inputError, readInput } from './json.ts';

const decodeNumberRecord = decodeVersionedJson({
  schema: Schema.Struct({ version: Schema.Literal(1), number: Schema.Int }),
  version: 1,
  root: 'item',
  fix: 'write it again',
});

describe('decodeVersionedJson', () => {
  test.each([1.5, Number.MAX_SAFE_INTEGER + 1])('rejects %s', (value) => {
    expect(() => decodeNumberRecord({ version: 1, number: value })).toThrow(
      inputError('item.number is not a safe integer'),
    );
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
