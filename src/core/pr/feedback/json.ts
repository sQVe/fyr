import { createHash } from 'node:crypto';

import { Effect, Schema } from 'effect';

export type JsonRecord = Record<string, unknown>;

// A JSON file that publish was handed, with the SHA-256 digest of its bytes.
export interface JsonFile {
  digest: string;
  parse: () => unknown;
}

// A plan, a document or a call that publish cannot run, as it was given.
export class PublishInputError extends Schema.TaggedError<
  PublishInputError,
  { readonly brand: unique symbol }
>()('PublishInputError', { message: Schema.String }) {}

export const inputError = (message: string): PublishInputError =>
  new PublishInputError({ message });

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const mismatch = (name: string, expected: string): PublishInputError =>
  inputError(`${name} is not ${expected}`);

const rejectMissing = (value: unknown, name: string): void => {
  if (value === undefined) {
    throw inputError(`${name} is missing`);
  }
};

// Each reader takes a value and its name in the file, such as `plan.replies[0].body`, and names it
// when the value is not what the file must hold.
export const readRecord = (value: unknown, name: string): JsonRecord => {
  rejectMissing(value, name);

  if (!isRecord(value)) {
    throw mismatch(name, 'an object');
  }

  return value;
};

export const readList = (value: unknown, name: string): unknown[] => {
  rejectMissing(value, name);

  if (!Array.isArray(value)) {
    throw mismatch(name, 'a list');
  }

  return value;
};

export const readString = (value: unknown, name: string): string => {
  rejectMissing(value, name);

  if (typeof value !== 'string') {
    throw mismatch(name, 'a string');
  }

  return value;
};

export const readNumber = (value: unknown, name: string): number => {
  rejectMissing(value, name);

  if (typeof value !== 'number') {
    throw mismatch(name, 'a number');
  }

  if (!Number.isSafeInteger(value)) {
    throw mismatch(name, 'a safe integer');
  }

  return value;
};

export const readBoolean = (value: unknown, name: string): boolean => {
  rejectMissing(value, name);

  if (typeof value !== 'boolean') {
    throw mismatch(name, 'a boolean');
  }

  return value;
};

// Names the values of a field, as in `a, b or c`.
export const describeChoices = (choices: string[]): string =>
  `${choices.slice(0, -1).join(', ')} or ${String(choices.at(-1))}`;

export const readChoice = (value: unknown, name: string, choices: string[]): string => {
  const choice = readString(value, name);

  if (!choices.includes(choice)) {
    throw mismatch(name, describeChoices(choices));
  }

  return choice;
};

// Takes every key of `Value`, so the compiler names a key that the writer adds and the reader lacks.
export const listKeys = <Value>(keys: Record<keyof Value, true>): string[] => Object.keys(keys);

export const rejectUnknownKeys = (record: JsonRecord, knownKeys: string[], name: string): void => {
  const unknownKey = Object.keys(record).find((key) => !knownKeys.includes(key));

  if (unknownKey !== undefined) {
    throw inputError(`${name} has the unknown key ${unknownKey}`);
  }
};

// Prints only a number, because a version nested deep enough to stop JSON.stringify can still parse.
const describeVersion = (version: unknown): string =>
  typeof version === 'number' ? `the version ${version}` : 'a version that is not a number';

// A file of another format can mean something else under the same keys, so a reader takes only the
// version that this fyr writes. `fix` says how to make a file of that version.
export const rejectOtherVersion = (
  record: JsonRecord,
  version: number,
  name: string,
  fix: string,
): void => {
  if (record.version === undefined) {
    throw inputError(`${name} has no version; ${fix}`);
  }

  if (record.version !== version) {
    const found = describeVersion(record.version);

    throw inputError(`${name} has ${found}, and this fyr reads only version ${version}; ${fix}`);
  }
};

const decoder = new TextDecoder('utf-8', { fatal: true });

const decodeText = (bytes: Uint8Array, name: string): string => {
  try {
    return decoder.decode(bytes);
  } catch {
    throw inputError(`${name} is not UTF-8 text`);
  }
};

const parseJson = (text: string, name: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    throw inputError(`${name} is not JSON`);
  }
};

// The digest covers the bytes of the file, so any change to the file changes it.
export const toJsonFile = (bytes: Uint8Array, path: string, name: string): JsonFile => {
  const label = `${name} ${path}`;

  return {
    digest: createHash('sha256').update(bytes).digest('hex'),
    parse: () => parseJson(decodeText(bytes, label), label),
  };
};

// Runs a reader of the plan or the document. Its refusal fails the effect, and any other throw is a
// bug.
export const readInput = <Value>(read: () => Value): Effect.Effect<Value, PublishInputError> =>
  Effect.suspend(() => {
    try {
      return Effect.succeed(read());
    } catch (error) {
      if (error instanceof PublishInputError) {
        return Effect.fail(error);
      }

      return Effect.die(error);
    }
  });
