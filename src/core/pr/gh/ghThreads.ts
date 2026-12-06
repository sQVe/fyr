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

// A thread comes with its first 100 comments. The comments after them are read by the node ID of
// the thread, one page a call.
const readThread = (node: JsonRecord, runGh: RunGh): ReviewThread => {
  const id = readString(node, 'id');

  const fetchPage = (cursor: string | undefined): JsonRecord => {
    const data = runPageQuery(threadCommentsQuery, ['-f', `id=${id}`], cursor, runGh);

    return readRecord(readRecord(data, 'node'), 'comments');
  };

  const comments = readLaterPages(readRecord(node, 'comments'), fetchPage);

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
  readPullRequestNodes(target, threadsQuery, pickThreads, runGh).map((thread) =>
    readThread(thread, runGh),
  );
