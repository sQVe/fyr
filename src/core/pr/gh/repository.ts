import { Result, Schema } from 'effect';

import { runOnRunGh } from './process.ts';
import type { RunGh } from './process.ts';
import { decodeGhResponse, runAndParse } from './response.ts';
import type { GhRead, GhResponseError } from './response.ts';

export interface Repository {
  owner: string;
  name: string;
}

export interface CurrentRepository {
  nameWithOwner: string;
  defaultBranch: string | undefined;
}

// gh fills `{owner}` and `{repo}` from the repository of the working directory, or from `GH_REPO`.
// It does so again for every call, so its answer can change between two calls, as after
// `gh repo set-default`.
export const repositoryOfGh = ['-F', 'owner={owner}', '-F', 'name={repo}'];

// Names a repository as it is written. `-f` keeps gh from reading a name such as `123` or `true`
// as anything but text.
export const nameRepository = (repository: Repository): string[] => [
  '-f',
  `owner=${repository.owner}`,
  '-f',
  `name=${repository.name}`,
];

const repositoryQuery = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    owner { login }
    name
  }
}`;

const askForRepository = ['api', 'graphql', ...repositoryOfGh, '-f', `query=${repositoryQuery}`];

const repositoryAnswer = Schema.Struct({
  data: Schema.Struct({
    repository: Schema.Struct({
      owner: Schema.Struct({ login: Schema.String }),
      name: Schema.String,
    }),
  }),
});

const decodeRepository = decodeGhResponse(repositoryAnswer);

const parseRepository = (output: string): Result.Result<Repository, GhResponseError> =>
  Result.map(decodeRepository(output), ({ data: { repository } }) => ({
    owner: repository.owner.login,
    name: repository.name,
  }));

// Asks which repository gh uses. A watcher asks once and names that repository in every later
// call, so all its calls are about one repository.
export const findRepository: GhRead<Repository> = runAndParse(askForRepository, parseRepository);

export const findRepositorySync = (runGh: RunGh): Repository => runOnRunGh(findRepository, runGh);

const currentRepositoryQuery = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    nameWithOwner
    defaultBranchRef { name }
  }
}`;

// A repository without commits has no default branch.
const decodeCurrentRepository = decodeGhResponse(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.Struct({
        nameWithOwner: Schema.String,
        defaultBranchRef: Schema.NullOr(Schema.Struct({ name: Schema.String })),
      }),
    }),
  }),
);

const parseCurrentRepository = (
  output: string,
): Result.Result<CurrentRepository, GhResponseError> =>
  Result.map(decodeCurrentRepository(output), (response) => {
    const { nameWithOwner, defaultBranchRef } = response.data.repository;

    return { nameWithOwner, defaultBranch: defaultBranchRef?.name };
  });

// Reads the repository that gh uses, as `owner/name`, and its default branch.
export const readCurrentRepository: GhRead<CurrentRepository> = runAndParse(
  ['api', 'graphql', ...repositoryOfGh, '-f', `query=${currentRepositoryQuery}`],
  parseCurrentRepository,
);
