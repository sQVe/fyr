import { describe, expect, test } from 'vitest';

import { makeDetailsResponse } from '../../../../tests/feedbackResponse.ts';
import {
  baseHead,
  head,
  pullRequestId,
  pullRequestUrl,
  repository,
} from '../../../../tests/pullRequestResponse.ts';
import { readPullRequestDetails } from './gh.ts';

describe('readPullRequestDetails', () => {
  test('reads the details of one pull request and the repository that gh uses', () => {
    const calls: string[][] = [];

    const details = readPullRequestDetails(30, (ghArguments) => {
      calls.push(ghArguments);

      return makeDetailsResponse();
    });

    expect({ calls, details }).toEqual({
      calls: [
        [
          'api',
          'graphql',
          '-F',
          'owner={owner}',
          '-F',
          'name={repo}',
          '-F',
          'number=30',
          '-f',
          expect.stringMatching(
            /^query=query\(\$owner: String!, \$name: String!, \$number: Int!\)/u,
          ),
        ],
      ],
      details: {
        repository,
        number: 30,
        id: pullRequestId,
        url: pullRequestUrl,
        state: 'open',
        isDraft: false,
        author: 'sQVe',
        viewer: 'sQVe',
        baseRefName: 'main',
        baseHead,
        headRefName: 'feat/read',
        headRefOid: head,
        headRepositoryUrl: 'https://github.com/sQVe/fyr',
        isCrossRepository: false,
        mergeable: 'MERGEABLE',
        body: 'Adds the read.',
      },
    });
  });

  test('reads a deleted author, base branch and head repository as absent', () => {
    const details = readPullRequestDetails(30, () =>
      makeDetailsResponse({
        state: 'CLOSED',
        isDraft: true,
        author: null,
        baseRef: null,
        headRepository: null,
        isCrossRepository: true,
      }),
    );

    expect(details).toMatchObject({
      state: 'closed',
      isDraft: true,
      author: undefined,
      baseHead: undefined,
      headRepositoryUrl: undefined,
      isCrossRepository: true,
    });
  });
});
