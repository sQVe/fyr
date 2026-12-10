import { Effect, Result, Schema } from 'effect';

import { runGhCommand } from './process.ts';
import type { Gh, GhCommandError } from './process.ts';
import { toPullRequestState } from './pullRequest.ts';
import type { PullRequestState } from './pullRequest.ts';
import { nameRepository } from './repository.ts';
import type { Repository } from './repository.ts';
import { decodeGhResponse, runAndParse } from './response.ts';
import type { GhRead, GhResponseError } from './response.ts';

export type MergeMethod = 'merge' | 'squash' | 'rebase';

export interface MergeState {
  state: PullRequestState;
  head: string;
  isQueued: boolean;
  isAutoMergeOn: boolean;
  mergeCommit: string | undefined;
}

const mergeMethodsQuery = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    mergeCommitAllowed
    squashMergeAllowed
    rebaseMergeAllowed
  }
}`;

const decodeMergeMethods = decodeGhResponse(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.Struct({
        mergeCommitAllowed: Schema.Boolean,
        squashMergeAllowed: Schema.Boolean,
        rebaseMergeAllowed: Schema.Boolean,
      }),
    }),
  }),
);

const parseMergeMethods = (output: string): Result.Result<MergeMethod[], GhResponseError> =>
  Result.map(decodeMergeMethods(output), ({ data: { repository } }) => {
    const methods: MergeMethod[] = [];

    if (repository.mergeCommitAllowed) {
      methods.push('merge');
    }

    if (repository.squashMergeAllowed) {
      methods.push('squash');
    }

    if (repository.rebaseMergeAllowed) {
      methods.push('rebase');
    }

    return methods;
  });

// The merge methods that the settings of the repository allow.
export const readAllowedMergeMethods = (repository: Repository): GhRead<MergeMethod[]> =>
  runAndParse(
    ['api', 'graphql', ...nameRepository(repository), '-f', `query=${mergeMethodsQuery}`],
    parseMergeMethods,
  );

const decodeMergeBase = decodeGhResponse(
  Schema.Struct({ merge_base_commit: Schema.Struct({ sha: Schema.String }) }),
);

const parseMergeBase = (output: string): Result.Result<string, GhResponseError> =>
  Result.map(decodeMergeBase(output), (comparison) => comparison.merge_base_commit.sha);

// The merge base of `base` and `head` as GitHub's compare API finds it. One commit a page keeps the
// answer small.
export const readMergeBase = (
  repository: Repository,
  base: string,
  head: string,
): GhRead<string> => {
  const { owner, name } = repository;
  const range = `${encodeURIComponent(base)}...${encodeURIComponent(head)}`;
  const path = `repos/${owner}/${name}/compare/${range}?per_page=1`;

  return runAndParse(['api', path], parseMergeBase);
};

const nameOption = ({ owner, name }: Repository): string[] => ['--repo', `${owner}/${name}`];

// GitHub refuses the merge when the head is no longer `head`.
export const mergeAtHead = (
  repository: Repository,
  number: number,
  head: string,
  method: MergeMethod,
): Effect.Effect<void, GhCommandError, Gh> => {
  const options = [...nameOption(repository), '--match-head-commit', head, `--${method}`];

  return runGhCommand(['pr', 'merge', String(number), ...options]).pipe(Effect.asVoid);
};

export const disableAutoMerge = (
  repository: Repository,
  number: number,
): Effect.Effect<void, GhCommandError, Gh> => {
  const options = [...nameOption(repository), '--disable-auto'];

  return runGhCommand(['pr', 'merge', String(number), ...options]).pipe(Effect.asVoid);
};

const mergeStateQuery = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      state
      headRefOid
      isInMergeQueue
      autoMergeRequest { enabledAt }
      mergeCommit { oid }
    }
  }
}`;

const decodeMergeState = decodeGhResponse(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.Struct({
        pullRequest: Schema.Struct({
          state: Schema.String,
          headRefOid: Schema.String,
          isInMergeQueue: Schema.Boolean,
          autoMergeRequest: Schema.NullOr(Schema.Struct({ enabledAt: Schema.String })),
          mergeCommit: Schema.NullOr(Schema.Struct({ oid: Schema.String })),
        }),
      }),
    }),
  }),
);

const parseMergeState = (output: string): Result.Result<MergeState, GhResponseError> =>
  Result.gen(function* () {
    const { data } = yield* decodeMergeState(output);
    const { pullRequest } = data.repository;
    const state = yield* toPullRequestState(pullRequest.state);

    return {
      state,
      head: pullRequest.headRefOid,
      isQueued: pullRequest.isInMergeQueue,
      isAutoMergeOn: pullRequest.autoMergeRequest !== null,
      mergeCommit: pullRequest.mergeCommit?.oid,
    };
  });

export const readMergeState = (repository: Repository, number: number): GhRead<MergeState> =>
  runAndParse(
    [
      'api',
      'graphql',
      ...nameRepository(repository),
      '-F',
      `number=${number}`,
      '-f',
      `query=${mergeStateQuery}`,
    ],
    parseMergeState,
  );
