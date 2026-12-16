import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { withGit } from '../../../../tests/gitService.ts';
import { runGitIn } from '../../../../tests/rebaseRepository.ts';
import { makeTemporaryFolder } from '../../../../tests/temporaryFolders.ts';
import { findFetchRemotes } from './fetchRemotes.ts';

const repositoryUrl = 'https://github.com/sQVe/fyr';

describe('findFetchRemotes', () => {
  it.effect('names each remote that fetches from the repository, whatever it pushes to', () =>
    Effect.gen(function* () {
      const runGit = runGitIn(makeTemporaryFolder('fyr-remotes-'));

      runGit(['init', '--quiet']);
      runGit(['remote', 'add', 'fork', 'https://github.com/octocat/fyr.git']);
      runGit(['remote', 'set-url', '--push', 'fork', 'https://github.com/sQVe/fyr.git']);
      runGit(['remote', 'add', 'local', '/srv/fyr.git']);
      runGit(['remote', 'add', 'partial', 'git@github.com:SQVE/fyr.git']);
      runGit(['config', 'remote.partial.promisor', 'true']);
      runGit(['config', 'remote.partial.partialclonefilter', 'blob:none']);
      runGit(['remote', 'add', 'upstream', 'https://github.com/sQVe/fyr.git']);
      runGit(['remote', 'set-url', '--push', 'upstream', 'https://github.com/octocat/fyr.git']);

      const remotes = yield* findFetchRemotes(repositoryUrl).pipe(withGit(runGit));

      expect(remotes).toEqual(['partial', 'upstream']);
    }),
  );

  it.effect('matches no remote when neither URL names a repository on GitHub', () =>
    Effect.gen(function* () {
      const runGit = runGitIn(makeTemporaryFolder('fyr-remotes-'));

      runGit(['init', '--quiet']);
      runGit(['remote', 'add', 'local', '/srv/fyr.git']);

      expect(yield* findFetchRemotes('file:///srv/other').pipe(withGit(runGit))).toEqual([]);
    }),
  );

  it.effect('names no remote in a repository without one', () =>
    Effect.gen(function* () {
      const runGit = runGitIn(makeTemporaryFolder('fyr-remotes-'));

      runGit(['init', '--quiet']);

      expect(yield* findFetchRemotes(repositoryUrl).pipe(withGit(runGit))).toEqual([]);
    }),
  );
});
