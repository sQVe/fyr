import { GhExitError } from './ghProcess.ts';
import type { RunGh } from './ghProcess.ts';
import type { Repository } from './ghRepository.ts';
import { readRecordList, readResponse, readString, unexpected } from './ghResponse.ts';
import type { JsonRecord } from './ghResponse.ts';

export type BaseChanges = { outcome: 'listed'; files: string[] } | { outcome: 'unknown' };

interface Comparison {
  hasLostCommits: boolean;
  files: string[];
}

const lostCommitsByStatus = new Map<string, boolean>([
  ['ahead', false],
  ['identical', false],
  ['behind', true],
  ['diverged', true],
]);

// A file that the base branch renamed counts under both of its names.
const readFileNames = (file: JsonRecord): string[] => {
  const name = readString(file, 'filename');
  const wasRenamed = file.previous_filename !== undefined;

  return wasRenamed ? [name, readString(file, 'previous_filename')] : [name];
};

// gh exits with a status of its own when GitHub refuses the compare, as it does for a head that
// it no longer knows after a force push. That head stays unknown, so the failure is an answer.
const fetchComparison = (path: string, runGh: RunGh): string | undefined => {
  try {
    return runGh(['api', path]);
  } catch (error) {
    const hasExitStatus = error instanceof GhExitError && error.exitStatus !== null;

    if (!hasExitStatus) {
      throw error;
    }

    return undefined;
  }
};

const readHasLostCommits = (comparison: JsonRecord): boolean => {
  const status = readString(comparison, 'status');
  const hasLostCommits = lostCommitsByStatus.get(status);

  if (hasLostCommits === undefined) {
    throw unexpected('status', 'a status that fyr knows');
  }

  return hasLostCommits;
};

// An answer that cannot be read stays the same on every later run, so it is no answer and no
// failure of the command.
const parseComparison = (output: string): Comparison | undefined => {
  try {
    const comparison = readResponse(output);

    return {
      hasLostCommits: readHasLostCommits(comparison),
      files: readRecordList(comparison, 'files').flatMap(readFileNames),
    };
  } catch {
    return undefined;
  }
};

// Asks GitHub for the files that the commits from the merge base of `base` and `head` up to `head`
// change. GitHub lists at most 300 files, all with the first page of commits, so one commit a
// page keeps the answer small.
const compareHeads = (
  repository: Repository,
  heads: { base: string; head: string },
  runGh: RunGh,
): Comparison | undefined => {
  const { owner, name } = repository;
  const path = `repos/${owner}/${name}/compare/${heads.base}...${heads.head}?per_page=1`;
  const output = fetchComparison(path, runGh);

  return output === undefined ? undefined : parseComparison(output);
};

// Lists the files that the base branch changed between two of its heads. After a rollback or a
// force push the new head lacks commits of the earlier one, and GitHub lists those from the other
// side only.
export const listBaseChanges = (
  repository: Repository,
  earlierHead: string,
  head: string,
  runGh: RunGh,
): BaseChanges => {
  const gained = compareHeads(repository, { base: earlierHead, head }, runGh);

  if (gained === undefined) {
    return { outcome: 'unknown' };
  }

  if (!gained.hasLostCommits) {
    return { outcome: 'listed', files: gained.files };
  }

  const lost = compareHeads(repository, { base: head, head: earlierHead }, runGh);

  if (lost === undefined) {
    return { outcome: 'unknown' };
  }

  return { outcome: 'listed', files: [...new Set([...gained.files, ...lost.files])] };
};
