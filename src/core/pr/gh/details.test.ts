import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { errorFields } from '../../../../tests/errorFields.ts';
import { makeDetailsResponse } from '../../../../tests/feedbackResponse.ts';
import { failureFields } from '../../../../tests/ghFailure.ts';
import { withGh } from '../../../../tests/ghService.ts';
import {
  baseHead,
  head,
  pullRequestId,
  pullRequestUrl,
  repository,
} from '../../../../tests/pullRequestResponse.ts';
import { readPullRequestDetails, readPullRequestDetailsSync } from './details.ts';
import { GhResponseError } from './response.ts';

describe('readPullRequestDetailsSync', () => {
  test('reads the details of one pull request and the repository that gh uses', () => {
    const calls: string[][] = [];

    const details = readPullRequestDetailsSync(30, (ghArguments) => {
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
    const details = readPullRequestDetailsSync(30, () =>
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

describe('readPullRequestDetails', () => {
  it.effect('asks gh what the synchronous read asks and reads the same details', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const details = yield* readPullRequestDetails(30).pipe(
        withGh((ghArguments) => {
          calls.push(ghArguments);

          return makeDetailsResponse({ author: null });
        }),
      );

      const syncCalls: string[][] = [];

      const syncDetails = readPullRequestDetailsSync(30, (ghArguments) => {
        syncCalls.push(ghArguments);

        return makeDetailsResponse({ author: null });
      });

      expect({ calls, details }).toEqual({ calls: syncCalls, details: syncDetails });
    }),
  );

  it.effect.each([
    {
      name: 'a pull request state it does not know',
      changes: { state: 'LOCKED' },
      message: "gh returned an unknown pull request state: 'LOCKED'",
    },
    {
      name: 'a body that is not a string',
      changes: { body: null },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.body: Expected string',
    },
    {
      name: 'a base branch without its target',
      changes: { baseRef: {} },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.baseRef.target: Missing key',
    },
  ])('fails on $name', ({ changes, message }) =>
    Effect.gen(function* () {
      const reading = readPullRequestDetails(30).pipe(withGh(() => makeDetailsResponse(changes)));
      const failure = yield* failureFields(reading);

      expect(failure).toEqual(errorFields(new GhResponseError({ message })));
    }),
  );
});
