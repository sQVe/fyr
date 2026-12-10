import { Effect, Schema } from 'effect';
import type { FileSystem, PlatformError } from 'effect';

import { isAncestor, resolveCommit } from '../git.ts';
import type { Git, GitCommandError, RunGit } from '../git.ts';
import { isNotFound } from '../platformError.ts';
import { compareRebase } from '../pr/restack.ts';
import { choosePrevious } from './record.ts';
import type { ReviewRecord } from './record.ts';
import { quote } from './refusal.ts';
import { readAllRecords, reviewFolder, walkChain } from './store.ts';
import type { Chain, ReviewFileError } from './store.ts';

export interface MergeRange {
  base: string;
  head: string;
}

export interface MergeRefusal {
  tag: 'unreviewed-head' | 'untriaged-finding' | 'blocked-finding';
  message: string;
}

// The record whose chain the merge rests on. `base` is the base that the first round of the chain
// must start at, and `replayed` names each reviewed commit by the commit that replays it.
interface Covering {
  record: ReviewRecord;
  base: string;
  replayed: ReadonlyMap<string, string>;
}

class RebaseComparisonError extends Schema.TaggedError<
  RebaseComparisonError,
  { readonly brand: unique symbol }
>()('RebaseComparisonError', { message: Schema.String }) {}

const refuseHead = (message: string): MergeRefusal => ({ tag: 'unreviewed-head', message });

const isWalkable = (record: ReviewRecord): boolean => record.clean && record.status === 'complete';

const findMissingCommit = Effect.fn('findMissingCommit')(function* (
  commits: readonly string[],
): Effect.fn.Return<string | undefined, GitCommandError, Git> {
  for (const commit of commits) {
    if ((yield* resolveCommit(commit)) === undefined) {
      return commit;
    }
  }

  return undefined;
});

// The clone has no review folder until its first review.
const readRecords = (folder: string) =>
  readAllRecords(folder).pipe(
    Effect.catchTag('PlatformError', (error) =>
      isNotFound(error) ? Effect.succeed([]) : Effect.fail(error),
    ),
  );

const describeFailedComparison = (error: unknown): RebaseComparisonError => {
  const message = error instanceof Error ? error.message : String(error);

  return new RebaseComparisonError({ message });
};

// A round of other commits covers the merged range when a rebase only moved those commits.
const carryRecord = Effect.fn('carryRecord')(function* (
  record: ReviewRecord,
  range: MergeRange,
  runGit: RunGit,
): Effect.fn.Return<Covering | undefined, GitCommandError | RebaseComparisonError, Git> {
  if ((yield* findMissingCommit([record.base, record.head])) !== undefined) {
    return undefined;
  }

  const ranges = {
    oldBase: record.base,
    oldHead: record.head,
    newBase: range.base,
    newHead: range.head,
  };

  const comparison = yield* Effect.try({
    try: () => compareRebase(ranges, runGit),
    catch: describeFailedComparison,
  });

  if (!comparison.isBaseOnly) {
    return undefined;
  }

  const replayed = new Map(
    comparison.commits.flatMap((match) =>
      match.kind === 'same' ? [[match.oldCommit, match.newCommit] as const] : [],
    ),
  );

  return { record, base: record.base, replayed };
});

const findCovering = Effect.fn('findCovering')(function* (
  records: readonly ReviewRecord[],
  range: MergeRange,
  runGit: RunGit,
): Effect.fn.Return<Covering | undefined, GitCommandError | RebaseComparisonError, Git> {
  const merged = { base: range.base, from: range.head };
  const atHead = choosePrevious(records, merged);

  if (atHead !== undefined && isWalkable(atHead)) {
    return { record: atHead, base: range.base, replayed: new Map() };
  }

  const carried: Covering[] = [];

  for (const record of records.filter(isWalkable)) {
    const covering = yield* carryRecord(record, range, runGit);

    if (covering !== undefined) {
      carried.push(covering);
    }
  }

  // A carried record stands for a round of the merged range, so the same order picks among them.
  const asMerged = carried.map(({ record }) => ({ ...record, ...range }));
  const preferred = choosePrevious(asMerged, merged);

  return carried.find((covering) => covering.record.report === preferred?.report);
});

// The chain must cover every commit from `base` to its head, each in a clean, complete round.
const findChainProblem = ({ records, end }: Chain, base: string): string | undefined => {
  const [newest] = records;
  const first = records.at(-1) ?? newest;
  const unusable = records.find((record) => !isWalkable(record));

  if (end !== 'root') {
    return `the chain of ${quote(newest.report)} does not reach a first round`;
  }

  if (unusable !== undefined) {
    return `the round ${quote(unusable.report)} is incomplete or not clean`;
  }

  if (first.from !== first.base) {
    return `the first round ${quote(first.report)} does not read from its base`;
  }

  if (first.base !== base) {
    return `the first round ${quote(first.report)} starts at ${first.base}, not at ${base}`;
  }

  return undefined;
};

// The record nearest the head holds the latest verdict of a finding.
const findVerdict = (records: readonly ReviewRecord[], id: string) =>
  records.find((record) => Object.hasOwn(record.verdicts, id))?.verdicts[id];

const isHeldByHead = Effect.fn('isHeldByHead')(function* (
  commit: string,
  head: string,
): Effect.fn.Return<boolean, GitCommandError, Git> {
  const isLocal = (yield* resolveCommit(commit)) !== undefined;

  return isLocal && (yield* isAncestor(commit, head));
});

const findFindingRefusal = Effect.fn('findFindingRefusal')(function* (
  records: readonly ReviewRecord[],
  head: string,
  replayed: Covering['replayed'],
): Effect.fn.Return<MergeRefusal | undefined, GitCommandError, Git> {
  const ids = [...new Set(records.flatMap((record) => record.findings))];
  const blocked: string[] = [];

  for (const id of ids) {
    const verdict = findVerdict(records, id);

    if (verdict === undefined) {
      return { tag: 'untriaged-finding', message: `finding ${quote(id)} has no triage verdict` };
    }

    if (verdict.verdict === 'blocked') {
      blocked.push(id);
    }

    if (verdict.verdict !== 'fixed') {
      continue;
    }

    const commit = replayed.get(verdict.commit) ?? verdict.commit;

    if (!(yield* isHeldByHead(commit, head))) {
      const message = `finding ${quote(id)} was fixed in ${commit}, which ${head} does not hold`;

      return { tag: 'untriaged-finding', message };
    }
  }

  const [firstBlocked] = blocked;

  return firstBlocked === undefined
    ? undefined
    : { tag: 'blocked-finding', message: `finding ${quote(firstBlocked)} is blocked` };
});

// Says why the review records do not allow the merge of `range.head` onto `range.base`, the merge
// base of the pull request.
export const findMergeRefusal = Effect.fn('findMergeRefusal')(function* (
  range: MergeRange,
  runGit: RunGit,
): Effect.fn.Return<
  MergeRefusal | undefined,
  GitCommandError | ReviewFileError | RebaseComparisonError | PlatformError.PlatformError,
  Git | FileSystem.FileSystem
> {
  const missing = yield* findMissingCommit([range.base, range.head]);

  if (missing !== undefined) {
    return refuseHead(`the commit ${missing} is not in the local repository`);
  }

  const folder = yield* reviewFolder;
  const records = yield* readRecords(folder);
  const covering = yield* findCovering(records, range, runGit);

  if (covering === undefined) {
    return refuseHead(`no clean, complete review record covers ${range.base}..${range.head}`);
  }

  const chain = yield* walkChain(folder, covering.record);
  const problem = findChainProblem(chain, covering.base);

  return problem === undefined
    ? yield* findFindingRefusal(chain.records, range.head, covering.replayed)
    : refuseHead(problem);
});
