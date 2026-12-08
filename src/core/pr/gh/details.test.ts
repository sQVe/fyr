import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { makeDetailsResponse } from '../../../../tests/feedbackResponse.ts';
import { failureOf } from '../../../../tests/ghFailure.ts';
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

const detailsCall = [
  'api',
  'graphql',
  '-F',
  'owner={owner}',
  '-F',
  'name={repo}',
  '-F',
  'number=30',
  '-f',
  expect.stringMatching(/^query=query\(\$owner: String!, \$name: String!, \$number: Int!\)/u),
];

describe('readPullRequestDetails', () => {
  it.effect('reads the details of one pull request and the repository that gh uses', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const details = yield* readPullRequestDetails(30).pipe(
        withGh((ghArguments) => {
          calls.push(ghArguments);

          return makeDetailsResponse();
        }),
      );

      expect({ calls, details }).toEqual({
        calls: [detailsCall],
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
    }),
  );

  it.effect('reads a deleted author, base branch and head repository as absent', () =>
    Effect.gen(function* () {
      const output = makeDetailsResponse({
        state: 'CLOSED',
        isDraft: true,
        author: null,
        baseRef: null,
        headRepository: null,
        isCrossRepository: true,
      });

      const details = yield* readPullRequestDetails(30).pipe(withGh(() => output));

      expect(details).toMatchObject({
        state: 'closed',
        isDraft: true,
        author: undefined,
        baseHead: undefined,
        headRepositoryUrl: undefined,
        isCrossRepository: true,
      });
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
      const failure = yield* failureOf(reading);

      expect(failure).toEqual(new GhResponseError({ message }));
    }),
  );
});

describe('readPullRequestDetailsSync', () => {
  test('reads the details through runGh', () => {
    const calls: string[][] = [];

    const details = readPullRequestDetailsSync(30, (ghArguments) => {
      calls.push(ghArguments);

      return makeDetailsResponse();
    });

    expect({ calls, number: details.number, body: details.body }).toEqual({
      calls: [detailsCall],
      number: 30,
      body: 'Adds the read.',
    });
  });
});
