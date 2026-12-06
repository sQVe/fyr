import { readBoolean, readData, readRecord, readRecordList, readString } from './ghJson.ts';
import type { JsonRecord } from './ghJson.ts';
import type { RunGh } from './ghProcess.ts';
import { nameRepository } from './ghRepository.ts';
import type { Repository } from './ghRepository.ts';

export interface PullRequestTarget {
  repository: Repository;
  number: number;
}

type PickList = (pullRequest: JsonRecord) => JsonRecord;

type FetchPage = (cursor: string | undefined) => JsonRecord;

// Runs a query whose list starts after `$cursor`. Without a cursor the list starts at its first
// entry. `-f` keeps gh from reading a cursor as anything but text.
export const runPageQuery = (
  query: string,
  fields: string[],
  cursor: string | undefined,
  runGh: RunGh,
): JsonRecord => {
  const cursorFields = cursor === undefined ? [] : ['-f', `cursor=${cursor}`];
  const output = runGh(['api', 'graphql', ...fields, ...cursorFields, '-f', `query=${query}`]);

  return readData(output);
};

// Collects the entries of `firstPage` and of every page after it.
export const readLaterPages = (firstPage: JsonRecord, fetchPage: FetchPage): JsonRecord[] => {
  const nodes: JsonRecord[] = [];
  let list = firstPage;

  for (;;) {
    nodes.push(...readRecordList(list, 'nodes'));

    const pageInfo = readRecord(list, 'pageInfo');

    if (!readBoolean(pageInfo, 'hasNextPage')) {
      return nodes;
    }

    list = fetchPage(readString(pageInfo, 'endCursor'));
  }
};

// Reads one list of a pull request to its end. `query` asks for one page of the list, and
// `pickList` finds the list in the answer.
export const readPullRequestNodes = (
  target: PullRequestTarget,
  query: string,
  pickList: PickList,
  runGh: RunGh,
): JsonRecord[] => {
  const fields = [...nameRepository(target.repository), '-F', `number=${target.number}`];

  const fetchPage: FetchPage = (cursor) => {
    const data = runPageQuery(query, fields, cursor, runGh);
    const repository = readRecord(data, 'repository');

    return pickList(readRecord(repository, 'pullRequest'));
  };

  return readLaterPages(fetchPage(undefined), fetchPage);
};
