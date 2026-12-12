import { Effect, Predicate } from 'effect';
import type { FileSystem, PlatformError } from 'effect';

import { ignoreReplacements, isAncestor, resolveCommit } from '../git.ts';
import type { Git, GitCommandError } from '../git.ts';
import { isNotFound } from '../platformError.ts';
import { compareRebase } from '../pr/restack/compare.ts';
import { choosePreferred, isCleanAndComplete, isWalkable } from './record.ts';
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

// A record that reviewed commits of the merged range. `base` is the base that the first round of its
// chain must start at, and `replayed` names each reviewed commit by the commit that replays it. Only
// the chain of a record with `coversHead` can show that the review reached the head.
interface Candidate {
  record: ReviewRecord;
  base: string;
  replayed: ReadonlyMap<string, string>;
  coversHead: boolean;
}

const refuseHead = (message: string): MergeRefusal => ({ tag: 'unreviewed-head', message });

const findMissingCommit = Effect.fn('findMissingCommit')(function* (
  commits: readonly string[],
): Effect.fn.Return<string | undefined, GitCommandError, Git> {
  for (const commit of commits) {
    if ((yield* resolveCommit(commit).pipe(ignoreReplacements)) === undefined) {
      return commit;
    }
  }

  return undefined;
});

const isHeldByHead = Effect.fn('isHeldByHead')(function* (
  commit: string,
  head: string,
): Effect.fn.Return<boolean, GitCommandError, Git> {
  const isLocal = (yield* resolveCommit(commit).pipe(ignoreReplacements)) !== undefined;

  return isLocal && (yield* isAncestor(commit, head).pipe(ignoreReplacements));
});

// The clone has no review folder until its first review.
const readRecords = (folder: string) =>
  readAllRecords(folder).pipe(
    Effect.catchTag('PlatformError', (error) =>
      isNotFound(error) ? Effect.succeed([]) : Effect.fail(error),
    ),
  );

// A round of other commits covers the merged range when a rebase only moved those commits.
const carryRecord = Effect.fn('carryRecord')(function* (
  record: ReviewRecord,
  range: MergeRange,
): Effect.fn.Return<Candidate | undefined, GitCommandError, Git> {
  if ((yield* findMissingCommit([record.base, record.head])) !== undefined) {
    return undefined;
  }

  const comparison = yield* compareRebase({
    oldBase: record.base,
    oldHead: record.head,
    newBase: range.base,
    newHead: range.head,
  });

  if (!comparison.isBaseOnly) {
    return undefined;
  }

  const replayed = new Map(
    comparison.commits.flatMap((match) =>
      match.kind === 'same' ? [[match.oldCommit, match.newCommit] as const] : [],
    ),
  );

  return { record, base: record.base, replayed, coversHead: true };
});

// A round from the merge base counts when the head holds its head, also when no rebase carries it.
const findCandidate = Effect.fn('findCandidate')(function* (
  record: ReviewRecord,
  range: MergeRange,
): Effect.fn.Return<Candidate | undefined, GitCommandError, Git> {
  const isFromBase = record.base === range.base;
  const unmoved = { record, base: range.base, replayed: new Map<string, string>() };

  if (isFromBase && record.head === range.head) {
    return { ...unmoved, coversHead: true };
  }

  const carried = yield* carryRecord(record, range);

  if (carried !== undefined) {
    return carried;
  }

  const isEarlierRound = isFromBase && (yield* isHeldByHead(record.head, range.head));

  return isEarlierRound ? { ...unmoved, coversHead: false } : undefined;
});

const listCandidates = Effect.fn('listCandidates')(function* (
  records: readonly ReviewRecord[],
  range: MergeRange,
): Effect.fn.Return<Candidate[], GitCommandError, Git> {
  // A round that lost independence covers nothing, but its findings must still be settled.
  const finished = records.filter(isCleanAndComplete);
  const found = yield* Effect.forEach(finished, (record) => findCandidate(record, range));

  return found.filter(Predicate.isNotUndefined);
});

// A candidate that no other walkable one continues ends a chain of its own, so a round that lost
// independence never hides the verdicts of a candidate it continues.
const isContinuedBy = (tip: Candidate, other: Candidate) =>
  other !== tip && isWalkable(other.record) && other.record.previous === tip.record.report;

const listTips = (candidates: readonly Candidate[]): Candidate[] =>
  candidates.filter((tip) => !candidates.some((other) => isContinuedBy(tip, other)));

// The chain must cover every commit from `base` to its head, each in a walkable round.
const findChainProblem = ({ records, end }: Chain, base: string): string | undefined => {
  const [newest] = records;
  const first = records.at(-1) ?? newest;
  const unusable = records.find((record) => !isWalkable(record));

  if (end !== 'root') {
    return `the chain of ${quote(newest.report)} does not reach a first round`;
  }

  if (unusable !== undefined) {
    return `the round ${quote(unusable.report)} is incomplete, not clean or not independent`;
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

const findFindingRefusal = Effect.fn('findFindingRefusal')(function* (
  records: readonly ReviewRecord[],
  head: string,
  replayed: Candidate['replayed'],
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

const findPreferred = <Value>(found: ReadonlyMap<ReviewRecord, Value>): Value | undefined => {
  const records = [...found.keys()];
  const preferred = choosePreferred(records);

  return preferred === undefined ? undefined : found.get(preferred);
};

// One sound chain to the head is enough.
const findCoverageRefusal = Effect.fn('findCoverageRefusal')(function* (
  folder: string,
  candidates: readonly Candidate[],
  range: MergeRange,
) {
  const coverings = candidates.filter(
    (candidate) => candidate.coversHead && isWalkable(candidate.record),
  );

  const problems = new Map<ReviewRecord, string>();

  for (const { record, base } of coverings) {
    const chain = yield* walkChain(folder, record);
    const problem = findChainProblem(chain, base);

    if (problem === undefined) {
      return undefined;
    }

    problems.set(record, problem);
  }

  const uncovered = `no clean, complete, independent review record covers ${range.base}..${range.head}`;

  return refuseHead(findPreferred(problems) ?? uncovered);
});

// Each tip must pass, also one whose chain is broken, so that no other chain hides its findings.
const findSettlementRefusal = Effect.fn('findSettlementRefusal')(function* (
  folder: string,
  tips: readonly Candidate[],
  head: string,
) {
  const refusals = new Map<ReviewRecord, MergeRefusal>();

  for (const { record, replayed } of tips) {
    const chain = yield* walkChain(folder, record);
    const refusal = yield* findFindingRefusal(chain.records, head, replayed);

    if (refusal !== undefined) {
      refusals.set(record, refusal);
    }
  }

  return findPreferred(refusals);
});

// Says why the review records do not allow the merge of `range.head` onto `range.base`, the merge
// base of the pull request.
export const findMergeRefusal = Effect.fn('findMergeRefusal')(function* (
  range: MergeRange,
): Effect.fn.Return<
  MergeRefusal | undefined,
  GitCommandError | ReviewFileError | PlatformError.PlatformError,
  Git | FileSystem.FileSystem
> {
  const missing = yield* findMissingCommit([range.base, range.head]);

  if (missing !== undefined) {
    return refuseHead(`the commit ${missing} is not in the local repository`);
  }

  const folder = yield* reviewFolder;
  const records = yield* readRecords(folder);
  const candidates = yield* listCandidates(records, range);
  const uncovered = yield* findCoverageRefusal(folder, candidates, range);

  if (uncovered !== undefined) {
    return uncovered;
  }

  const tips = listTips(candidates);

  return yield* findSettlementRefusal(folder, tips, range.head);
});
