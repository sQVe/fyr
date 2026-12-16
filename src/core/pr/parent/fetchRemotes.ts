import { Effect } from 'effect';

import { Git } from '../../git.ts';
import type { GitCommandError } from '../../git.ts';
import { describeAddress, readUrlRepository } from './git.ts';

// Git prints `<name>\t<url> (fetch)`, with the filter of a partial clone after it.
const fetchLinePattern = /^(\S+)\t(.+) \(fetch\)/u;

const readAddress = (url: string): string | undefined => {
  const repository = readUrlRepository(url);

  return repository === undefined ? undefined : describeAddress(repository);
};

// The remotes whose fetch URL names the repository at `repositoryUrl`.
export const findFetchRemotes = Effect.fn('findFetchRemotes')(function* (
  repositoryUrl: string,
): Effect.fn.Return<string[], GitCommandError, Git> {
  const git = yield* Git;
  const address = readAddress(repositoryUrl);

  if (address === undefined) {
    return [];
  }

  const output = yield* git.run(['remote', '--verbose']);

  return output.split('\n').flatMap((line) => {
    const match = fetchLinePattern.exec(line);
    const isSameRepository = match !== null && readAddress(String(match[2])) === address;

    return isSameRepository ? [String(match[1])] : [];
  });
});
