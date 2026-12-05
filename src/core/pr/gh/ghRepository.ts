import type { RunGh } from './ghProcess.ts';
import { readData, readRecord, readString } from './ghResponse.ts';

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

// Asks which repository gh uses. A watcher asks once and names that repository in every later
// call, so all its calls are about one repository.
export const findRepository = (runGh: RunGh): Repository => {
  const output = runGh(['api', 'graphql', ...repositoryOfGh, '-f', `query=${repositoryQuery}`]);
  const data = readData(output);
  const repository = readRecord(data, 'repository');
  const owner = readRecord(repository, 'owner');

  return { owner: readString(owner, 'login'), name: readString(repository, 'name') };
};
