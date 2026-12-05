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

// `--abbrev=40` prints full commit IDs. A line pairs an old commit with a new one, or with a run of
// dashes when that side has none.
const rangeDiffLine =
  /^\s*(?:\d+|-):\s+([0-9a-f]{40}|-+)\s+([=!<>])\s+(?:\d+|-):\s+([0-9a-f]{40}|-+)\s/v;

const readMatch = (line: string): CommitMatch | undefined => {
  const parts = rangeDiffLine.exec(line);

  if (parts === null) {
    return undefined;
  }

  const [, oldCommit = '', marker, newCommit = ''] = parts;

  if (marker === '<') {
    return { kind: 'dropped', oldCommit };
  }

  if (marker === '>') {
    return { kind: 'added', newCommit };
  }

  return { kind: marker === '=' ? 'same' : 'changed', oldCommit, newCommit };
};

const readMatches = (ranges: RebaseRanges, runGit: RunGit): CommitMatch[] => {
  const output = runGit([
    'range-diff',
    '--no-color',
    '--no-patch',
    '--abbrev=40',
    `${ranges.oldBase}..${ranges.oldHead}`,
    `${ranges.newBase}..${ranges.newHead}`,
  ]);

  return output
    .split('\n')
    .map(readMatch)
    .filter((match) => match !== undefined);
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

export const compareRebase = (ranges: RebaseRanges, runGit: RunGit): RebaseComparison => {
  const commits = readMatches(ranges, runGit);

  const problems = [
    ...readDetachedBase('old', ranges.oldBase, ranges.oldHead, runGit),
    ...readDetachedBase('new', ranges.newBase, ranges.newHead, runGit),
    ...readMerges('old', ranges.oldBase, ranges.oldHead, runGit),
    ...readMerges('new', ranges.newBase, ranges.newHead, runGit),
  ];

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
