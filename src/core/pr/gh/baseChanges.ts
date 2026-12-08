import { Effect, Result, Schema } from 'effect';

import { hasGhExitStatus, runGhCommand, runOnRunGh } from './process.ts';
import type { Gh, GhCommandError, RunGh } from './process.ts';
import type { Repository } from './repository.ts';
import { decodeGhResponse } from './response.ts';
import type { GhResponseError } from './response.ts';

export type BaseChanges = { outcome: 'listed'; files: string[] } | { outcome: 'unknown' };

interface Comparison {
  hasLostCommits: boolean;
  files: string[];
}

interface Heads {
  base: string;
  head: string;
}

const lostCommitsByStatus = {
  ahead: false,
  identical: false,
  behind: true,
  diverged: true,
} as const;

const comparisonAnswer = Schema.Struct({
  status: Schema.Literals(['ahead', 'identical', 'behind', 'diverged']),
  files: Schema.Array(
    Schema.Struct({
      filename: Schema.String,
      previous_filename: Schema.optionalKey(Schema.String),
    }),
  ),
});

const decodeComparison = decodeGhResponse(comparisonAnswer);

const unknownChanges: BaseChanges = { outcome: 'unknown' };

// Asks GitHub for the files that the commits from the merge base of `base` and `head` up to `head`
// change. GitHub lists at most 300 files, all with the first page of commits, so one commit a
// page keeps the answer small.
const askForComparison = (repository: Repository, heads: Heads): string[] => {
  const { owner, name } = repository;

  return ['api', `repos/${owner}/${name}/compare/${heads.base}...${heads.head}?per_page=1`];
};

// A file that the base branch renamed counts under both of its names.
const parseComparison = (output: string): Result.Result<Comparison, GhResponseError> =>
  decodeComparison(output).pipe(
    Result.map((comparison) => ({
      hasLostCommits: lostCommitsByStatus[comparison.status],
      files: comparison.files.flatMap((file) =>
        file.previous_filename === undefined
          ? [file.filename]
          : [file.filename, file.previous_filename],
      ),
    })),
  );

const answerBoth = (gained: Comparison, lost: Comparison | undefined): BaseChanges => {
  if (lost === undefined) {
    return unknownChanges;
  }

  return { outcome: 'listed', files: [...new Set([...gained.files, ...lost.files])] };
};

// gh exits with a status of its own when GitHub refuses the compare, as it does for a head that
// it no longer knows after a force push. That head stays unknown, so the failure is an answer. An
// answer that cannot be read stays the same on every later run, so it is no answer either.
const compareHeads = (
  repository: Repository,
  heads: Heads,
): Effect.Effect<Comparison | undefined, GhCommandError, Gh> =>
  runGhCommand(askForComparison(repository, heads)).pipe(
    Effect.flatMap((output) => Effect.fromResult(parseComparison(output))),
    Effect.catchTag('GhResponseError', () => Effect.undefined),
    Effect.catchIf(hasGhExitStatus, () => Effect.undefined),
  );

// Lists the files that the base branch changed between two of its heads. After a rollback or a
// force push the new head lacks commits of the earlier one, and GitHub lists those from the other
// side only.
export const listBaseChanges = Effect.fn('listBaseChanges')(function* (
  repository: Repository,
  earlierHead: string,
  head: string,
): Effect.fn.Return<BaseChanges, GhCommandError, Gh> {
  const gained = yield* compareHeads(repository, { base: earlierHead, head });

  if (gained === undefined) {
    return unknownChanges;
  }

  if (!gained.hasLostCommits) {
    return { outcome: 'listed', files: gained.files };
  }

  const lost = yield* compareHeads(repository, { base: head, head: earlierHead });

  return answerBoth(gained, lost);
});

export const listBaseChangesSync = (
  repository: Repository,
  earlierHead: string,
  head: string,
  runGh: RunGh,
): BaseChanges => runOnRunGh(listBaseChanges(repository, earlierHead, head), runGh);
