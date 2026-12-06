import { exitedWithStatusOne } from '../../core/git.ts';
import type { RunGit } from '../../core/git.ts';
import { compareRebase, describeRebase } from '../../core/pr/restack.ts';
import { describeError } from '../output.ts';
import type { CliOutput } from '../output.ts';
import type { RejectPrArguments } from './pr.ts';

type ResolvedCommits = { commits: string[] } | { problem: string };

const rebasedCommitCount = 4;

const commitIdPattern = /^[0-9a-f]+$/v;

const readRevision = (name: string, runGit: RunGit): string | undefined => {
  try {
    return runGit(['rev-parse', '--verify', '--quiet', '--end-of-options', name]).trim();
  } catch (error) {
    if (exitedWithStatusOne(error)) {
      return undefined;
    }

    throw error;
  }
};

// `--verify` also accepts a revision such as `^<commit>` and prints it with its `^`, so only a bare
// object ID passes on. `^{}` peels a tag, and peels nothing else.
const resolveCommit = (name: string, runGit: RunGit): string | undefined => {
  const objectId = readRevision(name, runGit);

  if (objectId === undefined || !commitIdPattern.test(objectId)) {
    return undefined;
  }

  const peeled = runGit(['rev-parse', '--verify', '--end-of-options', `${objectId}^{}`]);
  const commit = peeled.trim();
  const objectType = runGit(['cat-file', '-t', commit]).trim();

  return objectType === 'commit' ? commit : undefined;
};

const resolveCommits = (names: string[], runGit: RunGit): ResolvedCommits => {
  const commits: string[] = [];

  for (const name of names) {
    const commit = resolveCommit(name, runGit);

    if (commit === undefined) {
      return { problem: `'${name}' is not a commit` };
    }

    commits.push(commit);
  }

  return { commits };
};

const runPrRebased = (commits: string[], output: CliOutput, runGit: RunGit): number => {
  const [oldBase = '', oldHead = '', newBase = '', newHead = ''] = commits;

  try {
    const comparison = compareRebase({ oldBase, oldHead, newBase, newHead }, runGit);

    output.stdout(describeRebase(comparison));

    return comparison.isBaseOnly ? 0 : 1;
  } catch (error) {
    output.stderr(`fyr: pr rebased stopped: ${describeError(error)}\n`);

    return 2;
  }
};

export const runPrRebasedCommand = (
  rebasedArguments: string[],
  output: CliOutput,
  runGit: RunGit,
  rejectArguments: RejectPrArguments,
): number => {
  if (rebasedArguments.length !== rebasedCommitCount) {
    return rejectArguments('pr rebased needs four commits');
  }

  let resolved: ResolvedCommits;

  try {
    resolved = resolveCommits(rebasedArguments, runGit);
  } catch (error) {
    output.stderr(`fyr: pr rebased stopped: ${describeError(error)}\n`);

    return 2;
  }

  if ('problem' in resolved) {
    output.stderr(`fyr: pr rebased: ${resolved.problem}\n`);

    return 2;
  }

  return runPrRebased(resolved.commits, output, runGit);
};
