import { Effect } from 'effect';

import {
  catchStatusOne,
  Git,
  ignoreReplacements,
  isAncestor as isGitAncestor,
  resolveCommit as resolveGitCommit,
} from '../../git.ts';
import type { GitCommandError } from '../../git.ts';

type GitRead<Value> = Effect.Effect<Value, GitCommandError, Git>;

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

const readUrlRules: GitRead<string> = Effect.flatMap(Effect.service(Git), (git) =>
  catchStatusOne(
    git.run(['config', '-z', '--get-regexp', String.raw`^url\..*\.(push)?insteadof$`]),
  ).pipe(Effect.map((output) => output ?? '')),
);

const parseUrlRule = (rule: string) => {
  const split = rule.indexOf('\n');

  return split === -1
    ? { key: rule, prefix: '' }
    : { key: rule.slice(0, split), prefix: rule.slice(split + 1) };
};

// The key of each `insteadOf` or `pushInsteadOf` rule that rewrites `url`. git rewrites a URL that
// starts with the value of a rule, and an empty value starts every URL. `-z` ends each rule with a
// NUL and puts a line feed between its key and its value.
export const findUrlRewrites = (url: string): GitRead<string[]> =>
  Effect.map(readUrlRules, (rules) =>
    rules
      .split('\0')
      .filter((rule) => rule !== '')
      .map(parseUrlRule)
      .filter(({ prefix }) => url.startsWith(prefix))
      .map(({ key }) => key),
  );
