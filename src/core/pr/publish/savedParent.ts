import { Result, Schema } from 'effect';

import { inputError } from '../../publish/publish.ts';

const savedParentSchema = Schema.Struct({
  head: Schema.String,
  base: Schema.String,
  remote: Schema.NullOr(Schema.String),
  pullRequest: Schema.NullOr(Schema.Struct({ number: Schema.Int })),
  digest: Schema.String,
  problems: Schema.Array(Schema.String),
});

// What publish reads of a saved `fyr pr parent <base> --json` output.
export type SavedParent = typeof savedParentSchema.Type;

const decode = Schema.decodeUnknownResult(savedParentSchema);

export const parseSavedParent = (value: unknown): SavedParent => {
  const decoded = decode(value);

  if (Result.isFailure(decoded)) {
    throw inputError('the parent output is not what fyr pr parent --json prints');
  }

  return decoded.success;
};
