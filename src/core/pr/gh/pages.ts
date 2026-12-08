import { Effect, Result, Schema } from 'effect';

import type { Gh, GhCommandError } from './process.ts';
import { nameRepository } from './repository.ts';
import type { Repository } from './repository.ts';
import { failResponse, runAndParse } from './response.ts';
import type { GhRead, GhResponseError } from './response.ts';

export interface PullRequestTarget {
  repository: Repository;
  number: number;
}

interface FirstPage<Node> {
  readonly pageInfo: { readonly hasNextPage: boolean };
  readonly nodes: readonly Node[];
}

interface Page<Node> {
  readonly pageInfo: { readonly hasNextPage: boolean; readonly endCursor: string | null };
  readonly nodes: readonly Node[];
}

type AskPage = (cursor: string | undefined) => string[];

type ParsePage<Node> = (output: string) => Result.Result<Page<Node>, GhResponseError>;

const pageInfoAnswer = Schema.Struct({
  hasNextPage: Schema.Boolean,
  endCursor: Schema.NullOr(Schema.String),
});

export const pageAnswer = <Node extends Schema.Top>(
  node: Node,
): Schema.Struct<{
  readonly pageInfo: typeof pageInfoAnswer;
  readonly nodes: Schema.$Array<Node>;
}> => Schema.Struct({ pageInfo: pageInfoAnswer, nodes: Schema.Array(node) });

export const noPage: Page<never> = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] };

const pageMarkAnswer = Schema.Struct({ hasNextPage: Schema.Boolean });

// A list that asks for its first page and its page mark only.
export const firstPageAnswer = <Node extends Schema.Top>(
  node: Node,
): Schema.Struct<{
  readonly pageInfo: typeof pageMarkAnswer;
  readonly nodes: Schema.$Array<Node>;
}> => Schema.Struct({ pageInfo: pageMarkAnswer, nodes: Schema.Array(node) });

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

// Asks for the page of a list that starts after `cursor`. Without a cursor the list starts at its
// first entry. `-f` keeps gh from reading a cursor as anything but text.
export const askForPage =
  (query: string, fields: string[]): AskPage =>
  (cursor) => {
    const cursorFields = cursor === undefined ? [] : ['-f', `cursor=${cursor}`];

    return ['api', 'graphql', ...fields, ...cursorFields, '-f', `query=${query}`];
  };

// Asks for one page of a list of a pull request, with the query that `query` names.
export const askForPullRequestPage = (target: PullRequestTarget, query: string): AskPage =>
  askForPage(query, [...nameRepository(target.repository), '-F', `number=${target.number}`]);

const findNextCursor = <Node>({
  pageInfo,
}: Page<Node>): Result.Result<string | undefined, GhResponseError> => {
  if (!pageInfo.hasNextPage) {
    return Result.succeed(undefined);
  }

  if (pageInfo.endCursor === null) {
    return failResponse('gh returned a page that goes on but names no end cursor');
  }

  return Result.succeed(pageInfo.endCursor);
};

// Collects the entries of `firstPage` and of every page after it. A cursor that gh names twice
// would ask for the same page forever.
export const readLaterPages = Effect.fn('readLaterPages')(function* <Node>(
  firstPage: Page<Node>,
  askPage: AskPage,
  parsePage: ParsePage<Node>,
): Effect.fn.Return<Node[], GhCommandError | GhResponseError, Gh> {
  const nodes = [...firstPage.nodes];
  const askedCursors = new Set<string>();
  let cursor = yield* Effect.fromResult(findNextCursor(firstPage));

  while (cursor !== undefined) {
    if (askedCursors.has(cursor)) {
      return yield* Effect.fromResult(
        failResponse(`gh returned the page cursor '${cursor}' twice`),
      );
    }

    askedCursors.add(cursor);

    const page = yield* runAndParse(askPage(cursor), parsePage);

    nodes.push(...page.nodes);
    cursor = yield* Effect.fromResult(findNextCursor(page));
  }

  return nodes;
});

// Reads one list to its end. `askPage` asks for one page of the list, and `parsePage` finds the
// list in the answer.
export const readAllPages = <Node>(askPage: AskPage, parsePage: ParsePage<Node>): GhRead<Node[]> =>
  runAndParse(askPage(undefined), parsePage).pipe(
    Effect.flatMap((page) => readLaterPages(page, askPage, parsePage)),
  );
