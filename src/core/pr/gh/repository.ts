import { Result, Schema } from 'effect';
import type { Effect } from 'effect';

import type { Gh, GhCommandError, RunGh } from './process.ts';
import { decodeGhResponse, runAndParse, runAndParseSync } from './response.ts';
import type { GhResponseError } from './response.ts';

export interface Repository {
  owner: string;
  name: string;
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
export const findRepository: Effect.Effect<Repository, GhCommandError | GhResponseError, Gh> =
  runAndParse(askForRepository, parseRepository);

export const findRepositorySync = (runGh: RunGh): Repository =>
  runAndParseSync(runGh, askForRepository, parseRepository);
