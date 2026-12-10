import { Effect } from 'effect';

import {
  catchStatusOne,
  Git,
  ignoreReplacements,
  isAncestor as isGitAncestor,
  resolveCommit as resolveGitCommit,
} from '../git.ts';
import type { GitCommandError } from '../git.ts';

type GitRead<Value> = Effect.Effect<Value, GitCommandError, Git>;

interface DroppedCommit {
  commit: string;
  authorEmail: string;
}

// The full SHA of the commit that `name` names, when the repository holds one.
export const resolveCommit = (name: string): GitRead<string | undefined> =>
  resolveGitCommit(name).pipe(ignoreReplacements);

export const isTagObject = (sha: string): GitRead<boolean> =>
  Effect.flatMap(Effect.service(Git), (git) =>
    catchStatusOne(
      git.run(['rev-parse', '--verify', '--quiet', '--end-of-options', `${sha}^{tag}`]),
    ).pipe(Effect.map((output) => output?.trim() === sha)),
  ).pipe(ignoreReplacements);

export const isAncestor = (ancestor: string, descendant: string): GitRead<boolean> =>
  isGitAncestor(ancestor, descendant).pipe(ignoreReplacements);

const parseDroppedCommit = (line: string): DroppedCommit => {
  const split = line.indexOf('\t');

  return { commit: line.slice(0, split), authorEmail: line.slice(split + 1) };
};

// The commits that a branch loses when it moves from `from` to `to`.
export const listDroppedCommits = (from: string, to: string): GitRead<DroppedCommit[]> =>
  Effect.flatMap(Effect.service(Git), (git) =>
    git.run(['rev-list', '--no-commit-header', '--format=%H%x09%ae', from, `^${to}`]).pipe(
      Effect.map((output) =>
        output
          .split('\n')
          .filter((line) => line !== '')
          .map(parseDroppedCommit),
      ),
    ),
  ).pipe(ignoreReplacements);

// The commit that a branch of a remote repository points at, read from the remote itself. git
// matches a pattern against the end of each ref name, so only the line of the full name counts.
export const readRemoteHead = (url: string, branch: string): GitRead<string | undefined> => {
  const ref = `refs/heads/${branch}`;

  return Effect.flatMap(Effect.service(Git), (git) =>
    git.run(['ls-remote', '--refs', url, ref]).pipe(
      Effect.map((output) => {
        const line = output
          .split('\n')
          .map((entry) => entry.split('\t'))
          .find(([, name]) => name === ref);

        return line?.[0];
      }),
    ),
  );
};
