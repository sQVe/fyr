import { Effect, Result, Schema } from 'effect';

import type { Gh, GhCommandError, RunGh } from './process.ts';
import { nameRepository } from './repository.ts';
import type { Repository } from './repository.ts';
import { failResponse, runAndParse, runAndParseSync } from './response.ts';
import type { GhResponseError } from './response.ts';

export interface PullRequestTarget {
  repository: Repository;
  number: number;
}

interface Page<Node> {
  readonly pageInfo: { readonly hasNextPage: boolean; readonly endCursor: string | null };
  readonly nodes: readonly Node[];
}

type AskPage = (cursor: string | undefined) => string[];

type ParsePage<Node> = (output: string) => Result.Result<Page<Node>, GhResponseError>;

type Read<Value> = Effect.Effect<Value, GhCommandError | GhResponseError, Gh>;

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

// Collects the entries of `firstPage` and of every page after it.
export const readLaterPages = <Node>(
  firstPage: Page<Node>,
  askPage: AskPage,
  parsePage: ParsePage<Node>,
): Read<Node[]> =>
  Effect.fromResult(findNextCursor(firstPage)).pipe(
    Effect.flatMap((cursor) => {
      if (cursor === undefined) {
        return Effect.succeed([...firstPage.nodes]);
      }

      const nextPage = runAndParse(askPage(cursor), parsePage);

      const laterNodes = nextPage.pipe(
        Effect.flatMap((page) => readLaterPages(page, askPage, parsePage)),
      );

      return laterNodes.pipe(Effect.map((nodes) => [...firstPage.nodes, ...nodes]));
    }),
  );

export const readLaterPagesSync = <Node>(
  firstPage: Page<Node>,
  askPage: AskPage,
  parsePage: ParsePage<Node>,
  runGh: RunGh,
): Node[] => {
  const nodes: Node[] = [];
  let page = firstPage;

  for (;;) {
    nodes.push(...page.nodes);

    const cursor = Result.getOrThrow(findNextCursor(page));

    if (cursor === undefined) {
      return nodes;
    }

    page = runAndParseSync(runGh, askPage(cursor), parsePage);
  }
};

// Reads one list to its end. `askPage` asks for one page of the list, and `parsePage` finds the
// list in the answer.
export const readAllPages = <Node>(askPage: AskPage, parsePage: ParsePage<Node>): Read<Node[]> =>
  runAndParse(askPage(undefined), parsePage).pipe(
    Effect.flatMap((page) => readLaterPages(page, askPage, parsePage)),
  );

export const readAllPagesSync = <Node>(
  askPage: AskPage,
  parsePage: ParsePage<Node>,
  runGh: RunGh,
): Node[] =>
  readLaterPagesSync(
    runAndParseSync(runGh, askPage(undefined), parsePage),
    askPage,
    parsePage,
    runGh,
  );
