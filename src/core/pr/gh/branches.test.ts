import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { failureOf } from '../../../../tests/ghFailure.ts';
import { withGh } from '../../../../tests/ghService.ts';
import {
  branchNode,
  makeBranchesResponse,
  makeHeadsResponse,
  stackNode,
} from '../../../../tests/parentFakes.ts';
import { readBranches, readOpenHeads } from './branches.ts';
import { GhResponseError } from './response.ts';

const readThroughService = (response: string) =>
  readBranches('feat/b', 'feat/a').pipe(withGh(() => response));

describe('readBranches', () => {
  test('passes both branches as text fields, so a branch with a plus sign reaches GitHub whole', () => {
    const calls: string[][] = [];

    const reading = readBranches('feat/a+b', '@parent').pipe(
      withGh((ghArguments) => {
        calls.push(ghArguments);

        return makeBranchesResponse({});
      }),
    );

    Effect.runSync(reading);

    const [call = []] = calls;

    expect(call.slice(0, 11)).toEqual([
      'api',
      'graphql',
      '-F',
      'owner={owner}',
      '-F',
      'name={repo}',
      '-f',
      'head=feat/a+b',
      '-f',
      'base=@parent',
      '-f',
    ]);

    expect(call[11]).toContain('head: pullRequests(headRefName: $head, states: OPEN, first: 100)');

    expect(call[11]).toContain('base: pullRequests(headRefName: $base, states: OPEN, first: 100)');
  });

  it.effect('reads the repository, the default branch and each pull request with its stack', () =>
    Effect.gen(function* () {
      const response = makeBranchesResponse({
        head: [branchNode(78, { baseRefName: 'feat/a', headRefName: 'feat/b' })],
        base: [branchNode(77, { headRefName: 'feat/a', ...stackNode(46, 2, 3) })],
        defaultBranch: 'trunk',
      });

      const result = yield* readThroughService(response);

      expect(result).toEqual({
        repository: { host: 'github.com', owner: 'sQVe', name: 'fyr' },
        defaultBranch: 'trunk',
        pullRequests: [
          {
            number: 78,
            baseRefName: 'feat/a',
            headRepository: 'sQVe/fyr',
            stack: undefined,
            hasAutoMerge: false,
            isInMergeQueue: false,
          },
        ],
        parents: [
          {
            number: 77,
            baseRefName: 'main',
            headRepository: 'sQVe/fyr',
            stack: { number: 46, position: 2, size: 3, baseRefName: 'main' },
            hasAutoMerge: false,
            isInMergeQueue: false,
          },
        ],
      });
    }),
  );

  test('keeps pull requests from a fork on the head with their repository, but no fork parent', () => {
    const fork = { isCrossRepository: true, headRepository: { nameWithOwner: 'someone/fyr' } };

    const response = makeBranchesResponse({
      head: [branchNode(78, fork), branchNode(79, { headRepository: null })],
      base: [branchNode(5, fork), branchNode(6)],
    });

    const result = Effect.runSync(readThroughService(response));

    expect(
      result.pullRequests.map(({ number, headRepository }) => ({ number, headRepository })),
    ).toEqual([
      { number: 78, headRepository: 'someone/fyr' },
      { number: 79, headRepository: undefined },
    ]);

    expect(result.parents.map((pullRequest) => pullRequest.number)).toEqual([6]);
  });

  it.effect('reads auto-merge and a merge queue entry', () =>
    Effect.gen(function* () {
      const response = makeBranchesResponse({
        head: [branchNode(78, { autoMergeRequest: { enabledAt: 'now' } })],
        base: [branchNode(77, { mergeQueueEntry: { id: 'entry' } })],
      });

      const result = yield* readThroughService(response);

      expect(result.pullRequests[0]?.hasAutoMerge).toBe(true);
      expect(result.pullRequests[0]?.isInMergeQueue).toBe(false);
      expect(result.parents[0]?.hasAutoMerge).toBe(false);
      expect(result.parents[0]?.isInMergeQueue).toBe(true);
    }),
  );

  test('reads no parent for the default branch, so many pull requests from main do not fail', () => {
    const response = makeBranchesResponse({ base: [branchNode(5)], hasNextPage: true });
    const reading = readBranches('feat/b', 'main').pipe(withGh(() => response));
    const result = Effect.runSync(reading);

    expect(result.parents).toEqual([]);
  });

  it.effect('refuses a second page of pull requests', () =>
    Effect.gen(function* () {
      const failure = yield* failureOf(
        readThroughService(makeBranchesResponse({ hasNextPage: true })),
      );

      expect(failure).toEqual(
        new GhResponseError({
          message: "gh returned more than 100 entries in 'base', and fyr reads only the first 100",
        }),
      );
    }),
  );

  it.effect('refuses a second page of pull requests with the head as head', () =>
    Effect.gen(function* () {
      const failure = yield* failureOf(
        readThroughService(makeBranchesResponse({ hasNextHeadPage: true })),
      );

      expect(failure).toEqual(
        new GhResponseError({
          message: "gh returned more than 100 entries in 'head', and fyr reads only the first 100",
        }),
      );
    }),
  );

  it.effect('reads both branches through the Gh service', () =>
    Effect.gen(function* () {
      const response = makeBranchesResponse({ head: [branchNode(78)], base: [branchNode(77)] });
      const branches = yield* readThroughService(response);
      const numbers = [...branches.pullRequests, ...branches.parents].map(({ number }) => number);

      expect(numbers).toEqual([78, 77]);
    }),
  );

  it.effect.each([1.5, Number.MAX_SAFE_INTEGER + 1])(
    'fails on the pull request number %s, which is no safe integer',
    (number) =>
      Effect.gen(function* () {
        const response = makeBranchesResponse({ head: [branchNode(number)] });
        const failure = yield* failureOf(readThroughService(response));

        expect(failure).toEqual(
          new GhResponseError({
            message:
              'gh returned an unexpected response at data.repository.head.nodes[0].number: ' +
              'Expected an integer',
          }),
        );
      }),
  );

  it.effect('fails on a pull request in a stack without its stack entry', () =>
    Effect.gen(function* () {
      const node = branchNode(78, { ...stackNode(46, 2, 3), stackEntry: null });
      const response = makeBranchesResponse({ head: [node] });
      const failure = yield* failureOf(readThroughService(response));

      expect(failure).toEqual(
        new GhResponseError({
          message: 'gh returned an unexpected response: #78 is in a stack but has no stack entry',
        }),
      );
    }),
  );
});

describe('readOpenHeads', () => {
  it.effect('returns the open pull requests of this repository with the branch as head', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const numbers = yield* readOpenHeads('feat/a+b').pipe(
        withGh((ghArguments) => {
          calls.push(ghArguments);

          return makeHeadsResponse([branchNode(3), branchNode(4, { isCrossRepository: true })]);
        }),
      );

      expect(numbers).toEqual([3]);
      expect(calls[0]?.slice(6, 8)).toEqual(['-f', 'branch=feat/a+b']);

      expect(calls[0]?.[9]).toContain(
        'pullRequests(headRefName: $branch, states: OPEN, first: 100)',
      );
    }),
  );

  it.effect('fails on a second page of pull requests', () =>
    Effect.gen(function* () {
      const pullRequests = { pageInfo: { hasNextPage: true }, nodes: [] };
      const response = JSON.stringify({ data: { repository: { pullRequests } } });
      const reading = readOpenHeads('feat/a').pipe(withGh(() => response));
      const failure = yield* failureOf(reading);

      expect(failure).toEqual(
        new GhResponseError({
          message:
            "gh returned more than 100 entries in 'pullRequests', and fyr reads only the first 100",
        }),
      );
    }),
  );
});

const answeredRepository = {
  owner: { login: 'sQVe' },
  name: 'fyr',
  url: 'https://github.com/sQVe/fyr',
  defaultBranchRef: { name: 'main' },
  head: { pageInfo: { hasNextPage: false }, nodes: [] },
  base: { pageInfo: { hasNextPage: false }, nodes: [] },
};

const repositoryResponse = (changes: Record<string, unknown>) =>
  JSON.stringify({ data: { repository: { ...answeredRepository, ...changes } } });

const headResponse = (changes: Record<string, unknown>) =>
  makeBranchesResponse({ head: [branchNode(78, changes)] });

describe('the shape of an answer for branches', () => {
  it.effect.each([
    { path: 'owner.login', response: repositoryResponse({ owner: {} }) },
    { path: 'defaultBranchRef.name', response: repositoryResponse({ defaultBranchRef: {} }) },
    {
      path: 'head.nodes[0].headRepository.nameWithOwner',
      response: headResponse({ headRepository: {} }),
    },
    {
      path: 'head.nodes[0].autoMergeRequest.enabledAt',
      response: headResponse({ autoMergeRequest: {} }),
    },
    { path: 'head.nodes[0].mergeQueueEntry.id', response: headResponse({ mergeQueueEntry: {} }) },
    { path: 'head.nodes[0].stack.number', response: headResponse({ stack: {} }) },
    { path: 'head.nodes[0].stackEntry.position', response: headResponse({ stackEntry: {} }) },
  ])('fails on a missing key at $path', ({ path, response }) =>
    Effect.gen(function* () {
      const failure = yield* failureOf(readThroughService(response));
      const message = `gh returned an unexpected response at data.repository.${path}: Missing key`;

      expect(failure).toEqual(new GhResponseError({ message }));
    }),
  );
});

describe('the query for branches', () => {
  it.effect('asks for each field that a pull request and its repository are read from', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      yield* readBranches('feat/b', 'feat/a').pipe(
        withGh((ghArguments) => {
          calls.push(ghArguments);

          return makeBranchesResponse({});
        }),
      );

      const queryArgument = calls.flat().find((argument) => argument.startsWith('query=')) ?? '';
      const trimmedLines = queryArgument.split('\n').map((line) => line.trim());
      const lines = new Set(trimmedLines);

      const fields = [
        'owner { login }',
        'name',
        'url',
        'defaultBranchRef { name }',
        'pageInfo { hasNextPage }',
        'number',
        'baseRefName',
        'isCrossRepository',
        'headRepository { nameWithOwner }',
        'autoMergeRequest { enabledAt }',
        'mergeQueueEntry { id }',
        'stack { number size baseRefName }',
        'stackEntry { position }',
      ];

      expect(fields.filter((field) => !lines.has(field))).toEqual([]);
    }),
  );

  it.effect('ignores a malformed base section when the base is the default branch', () =>
    Effect.gen(function* () {
      const response = JSON.stringify({
        data: {
          repository: {
            owner: { login: 'sQVe' },
            name: 'fyr',
            url: 'https://github.com/sQVe/fyr',
            defaultBranchRef: { name: 'main' },
            head: { pageInfo: { hasNextPage: false }, nodes: [] },
            base: { nodes: null },
          },
        },
      });

      const result = yield* readBranches('feat/b', 'main').pipe(withGh(() => response));

      expect(result.parents).toEqual([]);
    }),
  );
});
