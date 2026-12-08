import { Schema } from 'effect';
import { describe, expect, test } from 'vitest';

class Refused extends Schema.TaggedError<Refused, { readonly brand: unique symbol }>()('Refused', {
  message: Schema.String,
  status: Schema.Int,
}) {}

class Lost extends Schema.TaggedError<Lost, { readonly brand: unique symbol }>()('Lost', {
  message: Schema.String,
}) {}

const throwing = (error: unknown) => (): never => {
  throw error;
};

describe('equality of tagged errors in tests', () => {
  test('tells apart two tagged errors whose messages differ', () => {
    expect(new Refused({ message: 'a', status: 1 })).not.toEqual(
      new Refused({ message: 'b', status: 1 }),
    );
  });

  test('tells apart two tagged errors whose fields differ', () => {
    expect(new Refused({ message: 'a', status: 1 })).not.toEqual(
      new Refused({ message: 'a', status: 2 }),
    );
  });

  test('tells apart two tagged errors of different classes', () => {
    expect(new Lost({ message: 'a' })).not.toEqual(new Refused({ message: 'a', status: 1 }));
  });

  test('matches a thrown tagged error only by its message too', () => {
    expect(throwing(new Lost({ message: 'a' }))).not.toThrow(new Lost({ message: 'b' }));
  });

  test('matches two tagged errors of one class, message and fields', () => {
    expect(new Refused({ message: 'a', status: 1 })).toEqual(
      new Refused({ message: 'a', status: 1 }),
    );
  });
});
