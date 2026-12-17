import { Effect, Predicate } from 'effect';
import type { FileSystem, PlatformError } from 'effect';

import { ignoreReplacements, resolveCommit } from '../git.ts';
import type { Git, GitCommandError } from '../git.ts';
import { isNotFound } from '../platformError.ts';
import { compareRebase } from '../pr/restack/compare.ts';
import { choosePreferred, isWalkable, readsWholeRange } from './record.ts';
import type { ReviewRecord } from './record.ts';
import { quote } from './refusal.ts';
import { findFindingRefusal, isHeldByHead } from './settlement.ts';
import type { MergeRefusal } from './settlement.ts';
import { readAllRecords, reviewFolder, walkChain } from './store.ts';
import type { Chain, ReviewFileError } from './store.ts';

export interface MergeRange {
  base: string;
  head: string;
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

interface WalkedCandidate extends Candidate {
  chain: Chain;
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
  // A round that is incomplete or lost independence covers nothing, but its findings must still be
  // settled.
  const clean = records.filter((record) => record.clean);
  const found = yield* Effect.forEach(clean, (record) => findCandidate(record, range));

  return found.filter(Predicate.isNotUndefined);
});

const walkCandidate = Effect.fn('walkCandidate')(function* (folder: string, candidate: Candidate) {
  const chain = yield* walkChain(folder, candidate.record);

  return { ...candidate, chain };
});

// A chain answers for every round that it reaches, so only a round that no other chain reaches is
// checked on its own. A chain that ends in a loop answers for none, or a loop would hide them all.
const listTips = (candidates: readonly WalkedCandidate[]): WalkedCandidate[] => {
  const ending = candidates.filter(({ chain }) => chain.end !== 'loop');
  const earlier = ending.flatMap(({ chain }) => chain.records.slice(1));
  const reports = earlier.map(({ report }) => report);
  const reached = new Set(reports);

  return candidates.filter(({ record }) => !reached.has(record.report));
};

// The rounds from the newest back to the first one that read the whole range cover it. The rounds
// before that one are in the chain for their findings only.
const listCoveringRounds = (records: readonly ReviewRecord[]): readonly ReviewRecord[] => {
  const wholeRange = records.findIndex(readsWholeRange);

  return wholeRange === -1 ? records : records.slice(0, wholeRange + 1);
};

// The chain must cover every commit from `base` to its head, each in a walkable round.
const findChainProblem = ({ records, end }: Chain, base: string): string | undefined => {
  const [newest] = records;
  const covering = listCoveringRounds(records);
  const first = covering.at(-1) ?? newest;
  const unusable = covering.find((record) => !isWalkable(record));

  if (end !== 'root') {
    return `the chain of ${quote(newest.report)} does not reach a first round`;
  }

  if (unusable !== undefined) {
    return `the round ${quote(unusable.report)} is incomplete, not clean or not independent`;
  }

  if (!readsWholeRange(first)) {
    return `the first round ${quote(first.report)} does not read from its base`;
  }

  if (first.base !== base) {
    return `the first round ${quote(first.report)} starts at ${first.base}, not at ${base}`;
  }

  return undefined;
};

const findPreferred = <Value>(found: ReadonlyMap<ReviewRecord, Value>): Value | undefined => {
  const records = [...found.keys()];
  const preferred = choosePreferred(records);

  return preferred === undefined ? undefined : found.get(preferred);
};

// One sound chain to the head is enough.
const findCoverageRefusal = (
  candidates: readonly WalkedCandidate[],
  range: MergeRange,
): MergeRefusal | undefined => {
  const coverings = candidates.filter(
    (candidate) => candidate.coversHead && isWalkable(candidate.record),
  );

  const problems = new Map<ReviewRecord, string>();

  for (const { record, base, chain } of coverings) {
    const problem = findChainProblem(chain, base);

    if (problem === undefined) {
      return undefined;
    }

    problems.set(record, problem);
  }

  const uncovered = `no clean, complete, independent review record covers ${range.base}..${range.head}`;

  return refuseHead(findPreferred(problems) ?? uncovered);
};

// Each tip must pass, also one whose chain is broken, so that no other chain hides its findings.
const findSettlementRefusal = Effect.fn('findSettlementRefusal')(function* (
  candidates: readonly WalkedCandidate[],
  head: string,
) {
  // A round after a rebase can name a carried one, so the replays of every candidate count.
  const replayed = new Map(candidates.flatMap((candidate) => [...candidate.replayed]));
  const refusals = new Map<ReviewRecord, MergeRefusal>();

  for (const { record, chain } of listTips(candidates)) {
    const refusal = yield* findFindingRefusal(chain.records, { head, replayed });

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
  const found = yield* listCandidates(records, range);
  const candidates = yield* Effect.forEach(found, (candidate) => walkCandidate(folder, candidate));
  const uncovered = findCoverageRefusal(candidates, range);

  if (uncovered !== undefined) {
    return uncovered;
  }

  return yield* findSettlementRefusal(candidates, range.head);
});
