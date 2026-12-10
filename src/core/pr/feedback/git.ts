import { devNull } from 'node:os';

import { Effect } from 'effect';

import { Git, joinStateFolder } from '../../git.ts';
import type { GitCommandError } from '../../git.ts';

type GitRead<Value> = Effect.Effect<Value, GitCommandError, Git>;

// A push sends the original objects and history, so reads must ignore replacements and grafts.
const readGit = (gitArguments: string[]): GitRead<string> =>
  Effect.flatMap(Effect.service(Git), (git) =>
    git.run(['--no-replace-objects', ...gitArguments], { GIT_GRAFT_FILE: devNull }),
  );

// Exit status 1 is an answer for these calls: `--verify --quiet` finds no object, `merge-base
// --is-ancestor` finds no ancestor, and `config --get-regexp` finds no key. Git exits with another
// status on an error.
const isAnswerStatus = (error: GitCommandError): boolean => error.exitStatus === 1;

const answerStatusOne =
  <Answer>(answer: Answer) =>
  <Value>(read: GitRead<Value>): GitRead<Value | Answer> =>
    read.pipe(Effect.catchIf(isAnswerStatus, () => Effect.succeed(answer)));

export const findLockFolder: GitRead<string> = Effect.map(
  readGit(['rev-parse', '--path-format=absolute', '--git-common-dir']),
  (output) => joinStateFolder(output, 'pr-feedback'),
);

const resolveObject = (revision: string): GitRead<string | undefined> =>
  readGit(['rev-parse', '--verify', '--quiet', '--end-of-options', revision]).pipe(
    Effect.map((output) => output.trim()),
    answerStatusOne(undefined),
  );

// The full SHA of the commit that `name` names, when the repository holds one.
export const resolveCommit = (name: string): GitRead<string | undefined> =>
  resolveObject(`${name}^{commit}`);

export const isTagObject = (sha: string): GitRead<boolean> =>
  Effect.map(resolveObject(`${sha}^{tag}`), (object) => object === sha);

export const isAncestor = (ancestor: string, descendant: string): GitRead<boolean> =>
  readGit(['merge-base', '--is-ancestor', ancestor, descendant]).pipe(
    Effect.as(true),
    answerStatusOne(false),
  );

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
  git
    .run(['config', '-z', '--get-regexp', String.raw`^url\..*\.(push)?insteadof$`])
    .pipe(answerStatusOne('')),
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
