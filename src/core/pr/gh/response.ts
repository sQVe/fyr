import { Effect, Result, Schema, SchemaIssue } from 'effect';

import { runGhCommand } from './process.ts';
import type { Gh, GhCommandError } from './process.ts';

type Parse<Value> = (output: string) => Result.Result<Value, GhResponseError>;

export type GhRead<Value> = Effect.Effect<Value, GhCommandError | GhResponseError, Gh>;

// gh's output did not hold what fyr reads.
export class GhResponseError extends Schema.TaggedError<
  GhResponseError,
  { readonly brand: unique symbol }
>()('GhResponseError', { message: Schema.String }) {}

export const failResponse = (message: string): Result.Result<never, GhResponseError> =>
  Result.fail(new GhResponseError({ message }));

const formatIssue = SchemaIssue.makeFormatterStandardSchemaV1();

const describeSegment = (key: PropertyKey, index: number): string => {
  if (typeof key === 'number') {
    return `[${key}]`;
  }

  return index === 0 ? String(key) : `.${String(key)}`;
};

const describePath = (path: readonly PropertyKey[]): string => path.map(describeSegment).join('');

const describeIssue = (issue: SchemaIssue.Issue): string => {
  const [first] = formatIssue(issue).issues;

  const path = (first?.path ?? []).map((segment) =>
    typeof segment === 'object' ? segment.key : segment,
  );

  const message = first?.message ?? 'the response does not match';

  if (path.length === 0) {
    return `gh returned an unexpected response: ${message}`;
  }

  return `gh returned an unexpected response at ${describePath(path)}: ${message}`;
};

const parseJson = (output: string): Result.Result<unknown, GhResponseError> =>
  Result.try({
    try: (): unknown => JSON.parse(output),
    catch: () => new GhResponseError({ message: 'gh returned output that is not JSON' }),
  });

// Decodes an already-parsed value. A failure names the place of the first problem in the value.
export const decodeGhValue = <Decoded extends Schema.Decoder<unknown>>(schema: Decoded) => {
  const decode = Schema.decodeUnknownResult(schema);

  return (value: unknown): Result.Result<Decoded['Type'], GhResponseError> =>
    Result.mapError(
      decode(value),
      (error) => new GhResponseError({ message: describeIssue(error.issue) }),
    );
};

// Decodes what gh printed. A failure names the place of the first problem in the output.
export const decodeGhResponse = <Decoded extends Schema.Decoder<unknown>>(schema: Decoded) => {
  const decode = decodeGhValue(schema);

  return (output: string): Result.Result<Decoded['Type'], GhResponseError> =>
    Result.flatMap(parseJson(output), decode);
};

// Runs gh through the Gh service and parses what it prints.
export const runAndParse = <Value>(
  ghArguments: readonly string[],
  parse: Parse<Value>,
): GhRead<Value> =>
  runGhCommand(ghArguments).pipe(Effect.flatMap((output) => Effect.fromResult(parse(output))));
