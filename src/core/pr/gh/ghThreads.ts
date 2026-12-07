import { readAuthor } from './ghAuthor.ts';
import type { Author } from './ghAuthor.ts';
import {
  readBoolean,
  readOptionalNumber,
  readOptionalString,
  readRecord,
  readString,
} from './ghJson.ts';
import type { JsonRecord } from './ghJson.ts';
import { readLaterPages, readPullRequestNodes, runPageQuery } from './ghPages.ts';
import type { PullRequestTarget } from './ghPages.ts';
import { hasGhExitStatus } from './ghProcess.ts';
import type { RunGh } from './ghProcess.ts';

interface ThreadComment {
  id: string;
  author: Author | undefined;
  body: string;
  createdAt: string;
  lastEditedAt: string | undefined;
}

export interface ReviewThread {
  id: string;
  path: string;
  line: number | undefined;
  isResolved: boolean;
  isOutdated: boolean;
  comments: ThreadComment[];
}

const commentsPage = `pageInfo { hasNextPage endCursor }
            nodes { id author { __typename login } body createdAt lastEditedAt }`;

const threadsQuery = `query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          isResolved
          isOutdated
          path
          line
          comments(first: 100) {
            ${commentsPage}
          }
        }
      }
    }
  }
}`;

const threadCommentsQuery = `query($id: ID!, $cursor: String) {
  node(id: $id) {
    ... on PullRequestReviewThread {
      comments(first: 100, after: $cursor) {
        ${commentsPage}
      }
    }
  }
}`;

const readComment = (node: JsonRecord): ThreadComment => ({
  id: readString(node, 'id'),
  author: readAuthor(node),
  body: readString(node, 'body'),
  createdAt: readString(node, 'createdAt'),
  lastEditedAt: readOptionalString(node, 'lastEditedAt'),
});

// A thread deleted after the list of threads was read no longer resolves by its node ID.
const isDeleted = (error: unknown, id: string): boolean =>
  hasGhExitStatus(error) &&
  error.message.includes(`Could not resolve to a node with the global id of '${id}'`);

const readComments = (node: JsonRecord, id: string, runGh: RunGh): JsonRecord[] | undefined => {
  const fetchPage = (cursor: string | undefined): JsonRecord => {
    const data = runPageQuery(threadCommentsQuery, ['-f', `id=${id}`], cursor, runGh);

    return readRecord(readRecord(data, 'node'), 'comments');
  };

  try {
    return readLaterPages(readRecord(node, 'comments'), fetchPage);
  } catch (error) {
    if (isDeleted(error, id)) {
      return undefined;
    }

    throw error;
  }
};

// A thread comes with its first 100 comments. The comments after them are read by the node ID of
// the thread, one page a call.
const readThread = (node: JsonRecord, runGh: RunGh): ReviewThread | undefined => {
  const id = readString(node, 'id');
  const comments = readComments(node, id, runGh);

  if (comments === undefined) {
    return undefined;
  }

  return {
    id,
    path: readString(node, 'path'),
    line: readOptionalNumber(node, 'line'),
    isResolved: readBoolean(node, 'isResolved'),
    isOutdated: readBoolean(node, 'isOutdated'),
    comments: comments.map(readComment),
  };
};

const pickThreads = (pullRequest: JsonRecord): JsonRecord =>
  readRecord(pullRequest, 'reviewThreads');

export const readReviewThreads = (target: PullRequestTarget, runGh: RunGh): ReviewThread[] =>
  readPullRequestNodes(target, threadsQuery, pickThreads, runGh).flatMap((node) => {
    const thread = readThread(node, runGh);

    return thread === undefined ? [] : [thread];
  });
