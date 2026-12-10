import { createHash } from 'node:crypto';

import { Effect, FileSystem, Predicate, Result, Schema } from 'effect';
import type { PlatformError, SchemaAST, SchemaIssue } from 'effect';

// A JSON file that publish was handed, with the SHA-256 digest of its bytes.
export interface JsonFile {
  digest: string;
  parse: () => unknown;
}

interface VersionedSchema<Decoded extends Schema.Decoder<unknown>> {
  schema: Decoded;
  version: number;
  root: string;
  fix: string;
}

// A plan, a document or a call that publish cannot run, as it was given.
export class PublishInputError extends Schema.TaggedError<
  PublishInputError,
  { readonly brand: unique symbol }
>()('PublishInputError', { message: Schema.String }) {}

export const inputError = (message: string): PublishInputError =>
  new PublishInputError({ message });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// Prints only a number, because a version nested deep enough to stop JSON.stringify can still parse.
const describeVersion = (version: unknown): string =>
  typeof version === 'number' ? `the version ${version}` : 'a version that is not a number';

// A file of another format can mean something else under the same keys, so a reader takes only the
// version that this fyr writes. `fix` says how to make a file of that version.
const checkVersion = (
  record: Record<string, unknown>,
  version: number,
  root: string,
  fix: string,
): void => {
  if (record.version === undefined) {
    throw inputError(`${root} has no version; ${fix}`);
  }

  if (record.version !== version) {
    const found = describeVersion(record.version);

    throw inputError(`${root} has ${found}, and this fyr reads only version ${version}; ${fix}`);
  }
};

const formatPath = (root: string, segments: readonly PropertyKey[]): string => {
  let result = root;

  for (const segment of segments) {
    result += typeof segment === 'number' ? `[${segment}]` : `.${String(segment)}`;
  }

  return result;
};

const joinChoices = (choices: readonly string[]): string =>
  choices.length <= 1
    ? (choices[0] ?? '')
    : `${choices.slice(0, -1).join(', ')} or ${String(choices.at(-1))}`;

const isObjectsAst = (ast: SchemaAST.AST): ast is SchemaAST.Objects =>
  Predicate.isTagged(ast, 'Objects');

const isLiteralAst = (ast: SchemaAST.AST): ast is SchemaAST.Literal =>
  Predicate.isTagged(ast, 'Literal');

const findUnionTag = (
  members: readonly SchemaAST.AST[],
): { tag: string; literals: string[] } | undefined => {
  const objects = members.filter(isObjectsAst);

  if (objects.length === 0 || objects.length !== members.length) {
    return undefined;
  }

  const [first] = objects;

  if (first === undefined) {
    return undefined;
  }

  for (const signature of first.propertySignatures) {
    if (typeof signature.name !== 'string' || !isLiteralAst(signature.type)) {
      continue;
    }

    const literals = objects.flatMap((object) => {
      const property = object.propertySignatures.find((item) => item.name === signature.name);

      return property !== undefined && isLiteralAst(property.type)
        ? [String(property.type.literal)]
        : [];
    });

    if (literals.length === objects.length) {
      return { tag: signature.name, literals };
    }
  }

  return undefined;
};

const describeTaggedUnion = (
  tagged: { tag: string; literals: string[] },
  input: unknown,
  root: string,
  segments: readonly PropertyKey[],
): string => {
  if (!isRecord(input)) {
    return `${formatPath(root, segments)} is not an object`;
  }

  const tagPath = formatPath(root, [...segments, tagged.tag]);
  const tagValue = input[tagged.tag];

  if (tagValue === undefined) {
    return `${tagPath} is missing`;
  }

  if (typeof tagValue !== 'string') {
    return `${tagPath} is not a string`;
  }

  return `${tagPath} is not ${joinChoices(tagged.literals)}`;
};

const describeSimpleAst = (ast: SchemaAST.AST): string => {
  if (Predicate.isTagged(ast, 'String')) {
    return 'a string';
  }

  if (Predicate.isTagged(ast, 'Number')) {
    return 'a number';
  }

  if (Predicate.isTagged(ast, 'Boolean')) {
    return 'a boolean';
  }

  if (Predicate.isTagged(ast, 'Arrays')) {
    return 'a list';
  }

  if (isObjectsAst(ast)) {
    return 'an object';
  }

  if (isLiteralAst(ast)) {
    return String(ast.literal);
  }

  return 'a valid value';
};

const describeUnionType = (
  ast: SchemaAST.Union,
  input: unknown,
  root: string,
  segments: readonly PropertyKey[],
): string => {
  const nonNull = ast.types.filter((member) => !Predicate.isTagged(member, 'Null'));

  if (nonNull.length === 1 && nonNull[0] !== undefined) {
    return input === undefined
      ? `${formatPath(root, segments)} is missing`
      : `${formatPath(root, segments)} is not ${describeSimpleAst(nonNull[0])}`;
  }

  const tagged = findUnionTag(nonNull);

  if (tagged !== undefined) {
    return describeTaggedUnion(tagged, input, root, segments);
  }

  const literals = nonNull.filter(isLiteralAst).map((member) => String(member.literal));
  const expected = literals.length > 0 ? joinChoices(literals) : 'a valid value';

  return `${formatPath(root, segments)} is not ${expected}`;
};

const describeInvalidType = (
  ast: SchemaAST.AST,
  input: unknown,
  root: string,
  segments: readonly PropertyKey[],
): string => {
  const location = formatPath(root, segments);

  if (input === undefined) {
    return `${location} is missing`;
  }

  if (Predicate.isTagged(ast, 'Union')) {
    return describeUnionType(ast, input, root, segments);
  }

  return `${location} is not ${describeSimpleAst(ast)}`;
};

const isNullInvalidType = (issue: SchemaIssue.Issue): boolean =>
  Predicate.isTagged(issue, 'InvalidType') && Predicate.isTagged(issue.ast, 'Null');

const isTagMismatch = (
  issue: SchemaIssue.Issue,
): { tag: PropertyKey; missing: boolean; literal: string | undefined } | undefined => {
  if (Predicate.isTagged(issue, 'Composite') && issue.issues.length === 1) {
    return isTagMismatch(issue.issues[0]);
  }

  if (!Predicate.isTagged(issue, 'Pointer') || issue.path.length !== 1) {
    return undefined;
  }

  const [tag] = issue.path;

  if (tag === undefined) {
    return undefined;
  }

  if (Predicate.isTagged(issue.issue, 'MissingKey')) {
    return { tag, missing: true, literal: undefined };
  }

  if (Predicate.isTagged(issue.issue, 'InvalidType') && isLiteralAst(issue.issue.ast)) {
    return {
      tag,
      missing: issue.issue.input === undefined,
      literal: String(issue.issue.ast.literal),
    };
  }

  return undefined;
};

const describeFilter = (
  issue: SchemaIssue.Filter,
  root: string,
  segments: readonly PropertyKey[],
): string => {
  const location = formatPath(root, segments);

  if (Predicate.isTagged(issue.issue, 'InvalidValue')) {
    const custom = issue.issue.annotations?.message;

    if (typeof custom === 'string') {
      const hasRoot = custom.startsWith(`${root}.`) || custom.startsWith(`${root} `);

      return hasRoot ? custom : `${location} ${custom}`;
    }
  }

  return `${location} is not a safe integer`;
};

const pickAnyOfMember = (
  issue: SchemaIssue.AnyOf,
  root: string,
  segments: readonly PropertyKey[],
): { message: string } | { member: SchemaIssue.Issue } => {
  const nonNull = issue.issues.filter((member) => !isNullInvalidType(member));

  if (nonNull.length === 0) {
    return { message: describeUnionType(issue.ast, issue.input, root, segments) };
  }

  if (nonNull.length === 1 && nonNull[0] !== undefined) {
    return { member: nonNull[0] };
  }

  const tagMismatches = nonNull.map(isTagMismatch);
  const [first] = tagMismatches;

  const allMatchSameTag =
    first !== undefined && tagMismatches.every((match) => match?.tag === first.tag);

  if (allMatchSameTag) {
    const tagPath = formatPath(root, [...segments, first.tag]);

    if (tagMismatches.some((match) => match?.missing === true)) {
      return { message: `${tagPath} is missing` };
    }

    const literals = tagMismatches
      .map((match) => match?.literal)
      .filter((literal): literal is string => literal !== undefined);

    return { message: `${tagPath} is not ${joinChoices(literals)}` };
  }

  const matched = nonNull.find((member) => isTagMismatch(member) === undefined) ?? nonNull[0];

  return matched === undefined
    ? { message: `${formatPath(root, segments)} is invalid` }
    : { member: matched };
};

const describeIssue = (
  issue: SchemaIssue.Issue,
  root: string,
  segments: readonly PropertyKey[],
): string => {
  if (Predicate.isTagged(issue, 'Pointer')) {
    return describeIssue(issue.issue, root, [...segments, ...issue.path]);
  }

  if (Predicate.isTagged(issue, 'Composite')) {
    return describeIssue(issue.issues[0], root, segments);
  }

  if (Predicate.isTagged(issue, 'MissingKey')) {
    return `${formatPath(root, segments)} is missing`;
  }

  if (Predicate.isTagged(issue, 'UnexpectedKey')) {
    const parent = formatPath(root, segments.slice(0, -1));
    const key = String(segments.at(-1));

    return `${parent} has the unknown key ${key}`;
  }

  if (Predicate.isTagged(issue, 'InvalidType')) {
    return describeInvalidType(issue.ast, issue.input, root, segments);
  }

  if (Predicate.isTagged(issue, 'Filter')) {
    return describeFilter(issue, root, segments);
  }

  if (Predicate.isTagged(issue, 'AnyOf')) {
    const picked = pickAnyOfMember(issue, root, segments);

    return 'message' in picked ? picked.message : describeIssue(picked.member, root, segments);
  }

  return `${formatPath(root, segments)} is invalid`;
};

// Decodes a versioned JSON object with Effect Schema, refusing unknown keys and naming the first
// invalid path in the thrown message.
export const decodeVersionedJson = <Decoded extends Schema.Decoder<unknown>>({
  schema,
  version,
  root,
  fix,
}: VersionedSchema<Decoded>): ((value: unknown) => Decoded['Type']) => {
  const decode = Schema.decodeUnknownResult(schema);

  return (value) => {
    if (!isRecord(value)) {
      throw inputError(`${root} is not an object`);
    }

    checkVersion(value, version, root, fix);

    const decoded = decode(value, { onExcessProperty: 'error', reportInput: true });

    if (Result.isFailure(decoded)) {
      throw inputError(describeIssue(decoded.failure.issue, root, []));
    }

    return decoded.success;
  };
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
const toJsonFile = (bytes: Uint8Array, path: string, name: string): JsonFile => {
  const label = `${name} ${path}`;

  return {
    digest: createHash('sha256').update(bytes).digest('hex'),
    parse: () => parseJson(decodeText(bytes, label), label),
  };
};

export const readJsonFile = (
  path: string,
  name: string,
): Effect.Effect<JsonFile, PlatformError.PlatformError, FileSystem.FileSystem> =>
  Effect.flatMap(Effect.service(FileSystem.FileSystem), (files) =>
    Effect.map(files.readFile(path), (bytes) => toJsonFile(bytes, path, name)),
  );

// A plan names the digest of each read that it was judged from. A file that changed since is another
// read, so the plan no longer says what was judged.
export const readNamedJsonFile = Effect.fn('readNamedJsonFile')(function* (
  { path, sha256 }: { readonly path: string; readonly sha256: string },
  name: string,
): Effect.fn.Return<
  JsonFile,
  PlatformError.PlatformError | PublishInputError,
  FileSystem.FileSystem
> {
  const file = yield* readJsonFile(path, name);

  if (file.digest !== sha256) {
    return yield* inputError(
      `${name} ${path} has the digest ${file.digest}, and the plan names ${sha256}`,
    );
  }

  return file;
});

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
