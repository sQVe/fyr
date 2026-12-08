import { Effect, Result, Schema, SchemaIssue } from 'effect';

import { Gh } from './process.ts';
import type { GhCommandError, RunGh } from './process.ts';

type Parse<Value> = (output: string) => Result.Result<Value, GhResponseError>;

interface FirstPage<Node> {
  readonly pageInfo: { readonly hasNextPage: boolean };
  readonly nodes: readonly Node[];
}

// gh's output did not hold what fyr reads.
export class GhResponseError extends Schema.TaggedError<
  GhResponseError,
  { readonly brand: unique symbol }
>()('GhResponseError', { message: Schema.String }) {}

export const failResponse = (message: string): Result.Result<never, GhResponseError> =>
  Result.fail(new GhResponseError({ message }));

const formatIssue = SchemaIssue.makeFormatterStandardSchemaV1();

const describePath = (path: readonly PropertyKey[]): string =>
  path
    .map((key) => (typeof key === 'number' ? `[${key}]` : `.${String(key)}`))
    .join('')
    .slice(1);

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

// Decodes what gh printed. A failure names the place of the first problem in the output.
export const decodeGhResponse = <Decoded extends Schema.Decoder<unknown>>(schema: Decoded) => {
  const decode = Schema.decodeUnknownResult(schema);

  return (output: string): Result.Result<Decoded['Type'], GhResponseError> =>
    Result.flatMap(parseJson(output), (value) =>
      Result.mapError(
        decode(value),
        (error) => new GhResponseError({ message: describeIssue(error.issue) }),
      ),
    );
};

// A list that asks for its first page only, which fyr refuses to read in part.
export const readFirstPage = <Node>(
  list: FirstPage<Node>,
  key: string,
): Result.Result<Node[], GhResponseError> => {
  if (list.pageInfo.hasNextPage) {
    return failResponse(
      `gh returned more than 100 entries in '${key}', and fyr reads only the first 100`,
    );
  }

  return Result.succeed([...list.nodes]);
};

// Runs gh through the Gh service and parses what it prints.
export const runAndParse = <Value>(
  ghArguments: readonly string[],
  parse: Parse<Value>,
): Effect.Effect<Value, GhCommandError | GhResponseError, Gh> =>
  Effect.service(Gh).pipe(
    Effect.flatMap((gh) => gh.run(ghArguments)),
    Effect.flatMap((output) => Effect.fromResult(parse(output))),
  );

// Runs gh through `runGh` for a caller that is not ported to Effect yet, and throws what the Gh
// service would fail with.
export const runAndParseSync = <Value>(
  runGh: RunGh,
  ghArguments: readonly string[],
  parse: Parse<Value>,
): Value => Result.getOrThrow(parse(runGh([...ghArguments])));

const pageMarkAnswer = Schema.Struct({ hasNextPage: Schema.Boolean });

// A list that asks for its first page and its page mark only.
export const firstPageAnswer = <Node extends Schema.Top>(
  node: Node,
): Schema.Struct<{
  readonly pageInfo: typeof pageMarkAnswer;
  readonly nodes: Schema.$Array<Node>;
}> => Schema.Struct({ pageInfo: pageMarkAnswer, nodes: Schema.Array(node) });
