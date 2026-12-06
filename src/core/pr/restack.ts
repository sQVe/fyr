import { exitedWithStatusOne } from '../git.ts';
import type { RunGit } from '../git.ts';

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

// Merge commits are named as problems, so the pairs hold only the linear commits.
const readCommits = (base: string, head: string, runGit: RunGit): string[] =>
  runGit(['rev-list', '--no-merges', '--reverse', `${base}..${head}`])
    .split('\n')
    .filter((commit) => commit !== '');

// Git prints the text in UTF-8, whatever the repository's log encoding. Text that still does not
// decode can hide a change, so it never counts as the same.
const readAuthorAndMessage = (commit: string, runGit: RunGit): string | undefined => {
  const text = runGit([
    'show',
    '--no-patch',
    '--no-show-signature',
    '--encoding=UTF-8',
    '--date=raw',
    '--format=%an%n%ae%n%ad%n%B',
    commit,
  ]);

  return text.includes('\uFFFD') ? undefined : text;
};

// A conflict means the rebase had to resolve it, so the commit changed.
const replayOldCommit = (oldCommit: string, newCommit: string, runGit: RunGit) => {
  try {
    const output = runGit([
      'merge-tree',
      '--write-tree',
      '--no-messages',
      `--merge-base=${oldCommit}^`,
      `${newCommit}^`,
      oldCommit,
    ]);

    return output.split('\n')[0];
  } catch (error) {
    if (exitedWithStatusOne(error)) {
      return undefined;
    }

    throw error;
  }
};

// A commit is the same when it is the clean replay of the old commit onto the new parent, as a
// rebase makes it, with the same author and message.
const isSameCommit = (oldCommit: string, newCommit: string, runGit: RunGit): boolean => {
  const oldIdentity = readAuthorAndMessage(oldCommit, runGit);
  const newIdentity = readAuthorAndMessage(newCommit, runGit);

  if (oldIdentity === undefined || oldIdentity !== newIdentity) {
    return false;
  }

  const newTree = runGit(['rev-parse', `${newCommit}^{tree}`]).trim();

  return replayOldCommit(oldCommit, newCommit, runGit) === newTree;
};

const pairCommits = (oldCommits: string[], newCommits: string[], runGit: RunGit) => {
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
      const kind = isSameCommit(oldCommit, newCommit, runGit) ? 'same' : 'changed';

      matches.push({ kind, oldCommit, newCommit });
    }
  }

  return matches;
};

const readMerges = (side: 'old' | 'new', base: string, head: string, runGit: RunGit): string[] =>
  runGit(['rev-list', '--merges', '--reverse', `${base}..${head}`])
    .split('\n')
    .filter((commit) => commit !== '')
    .map((commit) => `the ${side} range holds the merge commit ${commit}`);

// A base that the head does not hold leaves the range with the right commits on the wrong base.
const readDetachedBase = (side: 'old' | 'new', base: string, head: string, runGit: RunGit) => {
  const missing = runGit(['rev-list', '--max-count=1', `${head}..${base}`]);

  return missing === ''
    ? []
    : [`the ${side} base ${base} is not an ancestor of the ${side} head ${head}`];
};

// A push sends the objects themselves, so the comparison must not read their replacements.
export const compareRebase = (
  ranges: RebaseRanges,
  runGitWithReplacements: RunGit,
): RebaseComparison => {
  const runGit: RunGit = (gitArguments) =>
    runGitWithReplacements(['--no-replace-objects', ...gitArguments]);

  const problems = [
    ...readDetachedBase('old', ranges.oldBase, ranges.oldHead, runGit),
    ...readDetachedBase('new', ranges.newBase, ranges.newHead, runGit),
    ...readMerges('old', ranges.oldBase, ranges.oldHead, runGit),
    ...readMerges('new', ranges.newBase, ranges.newHead, runGit),
  ];

  const oldCommits = readCommits(ranges.oldBase, ranges.oldHead, runGit);
  const newCommits = readCommits(ranges.newBase, ranges.newHead, runGit);

  const commits = pairCommits(oldCommits, newCommits, runGit);

  const isUnchanged = commits.every((match) => match.kind === 'same');
  const isBaseOnly = isUnchanged && problems.length === 0;

  return { commits, problems, isBaseOnly };
};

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
