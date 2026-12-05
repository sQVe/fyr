import { describe, expect, test } from 'vitest';

import { read } from '../../../../tests/pullRequestFacts.ts';
import { connection, thread } from '../../../../tests/pullRequestResponse.ts';
import { readPullRequest } from './gh.ts';

describe('readPullRequest', () => {
  test.each([
    {
      name: 'output that is not JSON',
      output: 'not json',
      message: 'gh returned output that is not JSON',
    },
    {
      name: 'a JSON value that is not an object',
      output: '[]',
      message: 'gh returned an unexpected response: the response is not an object',
    },
    {
      name: 'no data',
      output: '{}',
      message: "gh returned an unexpected response: 'data' is not an object",
    },
  ])('refuses $name', ({ output, message }) => {
    expect(() => readPullRequest(30, () => output)).toThrow(new Error(message));
  });

  test.each([
    {
      name: 'threads without a page marker',
      changes: { reviewThreads: { nodes: [] } },
      message: "gh returned an unexpected response: 'pageInfo' is not an object",
    },
    {
      name: 'a page marker that is not a boolean',
      changes: { reviewThreads: { pageInfo: { hasNextPage: 'no' }, nodes: [] } },
      message: "gh returned an unexpected response: 'hasNextPage' is not a boolean",
    },
    {
      name: 'threads that are not a list',
      changes: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: {} } },
      message: "gh returned an unexpected response: 'nodes' is not a list of objects",
    },
    {
      name: 'a thread that is not an object',
      changes: { reviewThreads: connection([thread(true), 'thread']) },
      message: "gh returned an unexpected response: 'nodes' is not a list of objects",
    },
  ])('refuses $name', ({ changes, message }) => {
    expect(() => read(changes)).toThrow(new Error(message));
  });
});
