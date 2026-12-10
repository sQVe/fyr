import { Effect } from 'effect';

import { catchStatusOne, commitIdPattern, Git, ignoreReplacements } from '../../git.ts';
import type { GitCommandError } from '../../git.ts';

export interface RebaseRanges {
  oldBase: string;
  oldHead: string;
  newBase: string;
  newHead: string;
}

type CommitMatch =
  | { kind: 'same' | 'changed'; oldCommit: string; newCommit: string }
  | { kind: 'dropped'; oldCommit: string }
  | { kind: 'added'; newCommit: string };

export interface RebaseComparison {
  commits: CommitMatch[];
  problems: string[];
  isBaseOnly: boolean;
}

export type ResolvedRebaseCommits = { commits: string[] } | { problem: string };

type GitRead<Value> = Effect.Effect<Value, GitCommandError, Git>;

// `--verify` also accepts a revision such as `^<commit>` and prints it with its `^`, so only a bare
// object ID passes on. `^{}` peels a tag, and peels nothing else.
const resolveCommit = Effect.fn('resolveCommit')(function* (
  name: string,
): Effect.fn.Return<string | undefined, GitCommandError, Git> {
  const git = yield* Git;

  const objectId = (yield* catchStatusOne(
    git.run(['rev-parse', '--verify', '--quiet', '--end-of-options', name]),
  ))?.trim();

  if (objectId === undefined || !commitIdPattern.test(objectId)) {
    return undefined;
  }

  const peeled = yield* git.run(['rev-parse', '--verify', '--end-of-options', `${objectId}^{}`]);
  const commit = peeled.trim();
  const objectType = (yield* git.run(['cat-file', '-t', commit])).trim();

  return objectType === 'commit' ? commit : undefined;
});

export const resolveRebaseCommits = Effect.fn('resolveRebaseCommits')(function* (
  names: readonly string[],
): Effect.fn.Return<ResolvedRebaseCommits, GitCommandError, Git> {
  const commits: string[] = [];

  for (const name of names) {
    const commit = yield* resolveCommit(name);

    if (commit === undefined) {
      return { problem: `'${name}' is not a commit` };
    }

    commits.push(commit);
  }

  return { commits };
});

const runGit = (gitArguments: readonly string[]): GitRead<string> =>
  Effect.service(Git).pipe(Effect.flatMap((git) => git.run(gitArguments)));

const listCommits = (gitArguments: readonly string[]): GitRead<string[]> =>
  runGit(gitArguments).pipe(
    Effect.map((output) => output.split('\n').filter((commit) => commit !== '')),
  );

// Merge commits are named as problems, so the pairs hold only the linear commits.
const readCommits = (base: string, head: string) =>
  listCommits(['rev-list', '--no-merges', '--reverse', `${base}..${head}`]);

// Git prints the text in UTF-8, whatever the repository's log encoding. Text that still does not
// decode can hide a change, so it never counts as the same.
const readAuthorAndMessage = (commit: string): GitRead<string | undefined> =>
  runGit([
    'show',
    '--no-patch',
    '--no-show-signature',
    '--encoding=UTF-8',
    '--date=raw',
    '--format=%an%n%ae%n%ad%n%B',
    commit,
  ]).pipe(Effect.map((text) => (text.includes('\uFFFD') ? undefined : text)));

// A conflict means the rebase had to resolve it, so the commit changed.
const replayOldCommit = (oldCommit: string, newCommit: string): GitRead<string | undefined> => {
  const replay = runGit([
    'merge-tree',
    '--write-tree',
    '--no-messages',
    `--merge-base=${oldCommit}^`,
    `${newCommit}^`,
    oldCommit,
  ]).pipe(Effect.map((output) => output.split('\n')[0]));

  return catchStatusOne(replay);
};

// A commit is the same when it is the clean replay of the old commit onto the new parent, as a
// rebase makes it, with the same author and message.
const isSameCommit = Effect.fn('isSameCommit')(function* (oldCommit: string, newCommit: string) {
  const oldIdentity = yield* readAuthorAndMessage(oldCommit);
  const newIdentity = yield* readAuthorAndMessage(newCommit);

  if (oldIdentity === undefined || oldIdentity !== newIdentity) {
    return false;
  }

  const newTree = yield* runGit(['rev-parse', `${newCommit}^{tree}`]);
  const replayedTree = yield* replayOldCommit(oldCommit, newCommit);

  return replayedTree === newTree.trim();
});

const pairCommits = Effect.fn('pairCommits')(function* (
  oldCommits: string[],
  newCommits: string[],
) {
  const matches: CommitMatch[] = [];
  const length = Math.max(oldCommits.length, newCommits.length);

  for (let index = 0; index < length; index += 1) {
    const oldCommit = oldCommits[index];
    const newCommit = newCommits[index];

    if (newCommit === undefined) {
      matches.push({ kind: 'dropped', oldCommit: String(oldCommit) });
    } else if (oldCommit === undefined) {
      matches.push({ kind: 'added', newCommit });
    } else {
      const kind = (yield* isSameCommit(oldCommit, newCommit)) ? 'same' : 'changed';

      matches.push({ kind, oldCommit, newCommit });
    }
  }

  return matches;
});

const readMerges = (side: 'old' | 'new', base: string, head: string) =>
  listCommits(['rev-list', '--merges', '--reverse', `${base}..${head}`]).pipe(
    Effect.map((merges) =>
      merges.map((commit) => `the ${side} range holds the merge commit ${commit}`),
    ),
  );

// A base that the head does not hold leaves the range with the right commits on the wrong base.
const readDetachedBase = (side: 'old' | 'new', base: string, head: string) =>
  runGit(['rev-list', '--max-count=1', `${head}..${base}`]).pipe(
    Effect.map((missing) =>
      missing === ''
        ? []
        : [`the ${side} base ${base} is not an ancestor of the ${side} head ${head}`],
    ),
  );

const compareObjects = Effect.fn('compareObjects')(function* (ranges: RebaseRanges) {
  const oldDetached = yield* readDetachedBase('old', ranges.oldBase, ranges.oldHead);
  const newDetached = yield* readDetachedBase('new', ranges.newBase, ranges.newHead);
  const oldMerges = yield* readMerges('old', ranges.oldBase, ranges.oldHead);
  const newMerges = yield* readMerges('new', ranges.newBase, ranges.newHead);
  const problems = [...oldDetached, ...newDetached, ...oldMerges, ...newMerges];

  const oldCommits = yield* readCommits(ranges.oldBase, ranges.oldHead);
  const newCommits = yield* readCommits(ranges.newBase, ranges.newHead);

  const commits = yield* pairCommits(oldCommits, newCommits);

  const isUnchanged = commits.every((match) => match.kind === 'same');
  const isBaseOnly = isUnchanged && problems.length === 0;

  return { commits, problems, isBaseOnly };
});

// A push sends the objects themselves, so the comparison must not read their replacements.
export const compareRebase = (ranges: RebaseRanges): GitRead<RebaseComparison> =>
  compareObjects(ranges).pipe(ignoreReplacements);

const describeMatch = (match: CommitMatch): string => {
  if (match.kind === 'dropped') {
    return `Commit: dropped ${match.oldCommit}\n`;
  }

  if (match.kind === 'added') {
    return `Commit: added ${match.newCommit}\n`;
  }

  return `Commit: ${match.kind} ${match.oldCommit} ${match.newCommit}\n`;
};

export const describeRebase = (comparison: RebaseComparison): string => {
  const verdict = comparison.isBaseOnly ? 'base-only' : 'changed';

  const commitLines = comparison.commits.map(describeMatch).join('');
  const problemLines = comparison.problems.map((problem) => `Problem: ${problem}\n`).join('');

  return `${commitLines}${problemLines}Rebase: ${verdict}\n`;
};
