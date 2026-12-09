import { Effect, Schema } from 'effect';

const refusalTags = [
  'missing-report',
  'report-outside-reviews',
  'report-not-markdown',
  'report-not-file',
  'report-not-range',
  'report-range-mismatch',
  'unknown-commit',
  'base-not-ancestor',
  'from-not-ancestor',
  'record-exists',
  'unknown-from',
  'no-record',
  'broken-chain',
  'unknown-finding',
  'fixed-outside-range',
] as const;

const reviewRefusal = Schema.Struct({ tag: Schema.Literals(refusalTags), message: Schema.String });

export type ReviewRefusal = typeof reviewRefusal.Type;

// A refusal names input that the caller must fix. The first refusal names the result.
export class ReviewRefusedError extends Schema.TaggedError<
  ReviewRefusedError,
  { readonly brand: unique symbol }
>()('ReviewRefusedError', { refusals: Schema.NonEmptyArray(reviewRefusal) }) {
  // A stop line that reaches the refusal as a defect, as after a lock release fails, says why.
  override get message(): string {
    return this.refusals[0].message;
  }
}

// A refusal prints input in JSON quotes, so a control character in it cannot start a line of its
// own, such as a false `Result:` line.
export const quote = (value: string): string => JSON.stringify(value);

export const refuse = (
  first: ReviewRefusal,
  ...rest: ReviewRefusal[]
): Effect.Effect<never, ReviewRefusedError> =>
  Effect.fail(new ReviewRefusedError({ refusals: [first, ...rest] }));

export const refuseAny = (
  refusals: readonly ReviewRefusal[],
): Effect.Effect<void, ReviewRefusedError> => {
  const [first, ...rest] = refusals;

  return first === undefined ? Effect.void : refuse(first, ...rest);
};
