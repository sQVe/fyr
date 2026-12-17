import { Effect, Order } from 'effect';

import { ignoreReplacements, isAncestor, resolveCommit } from '../git.ts';
import type { Git, GitCommandError } from '../git.ts';
import { isCurrent, isWalkable, listFindingIds } from './record.ts';
import type { CurrentRecord, Finding, Rating, RecordedVerdict, ReviewRecord } from './record.ts';
import { quote } from './refusal.ts';

export interface MergeRefusal {
  tag: 'unreviewed-head' | 'old-record' | 'untriaged-finding' | 'blocked-finding' | 'open-finding';
  message: string;
}

type ConfirmedFinding = Extract<Finding, { status: 'confirmed' }>;

// `head` is the merged head, and `replayed` names each reviewed commit by the commit that replays it
// after a rebase.
interface MergedHead {
  head: string;
  replayed: ReadonlyMap<string, string>;
}

const ratingRanks: Readonly<Record<Rating, number>> = { low: 0, medium: 1, high: 2 };

const byRating = Order.mapInput(Order.Number, (rating: Rating) => ratingRanks[rating]);

export const isHeldByHead = Effect.fn('isHeldByHead')(function* (
  commit: string,
  head: string,
): Effect.fn.Return<boolean, GitCommandError, Git> {
  const isLocal = (yield* resolveCommit(commit).pipe(ignoreReplacements)) !== undefined;

  return isLocal && (yield* isAncestor(commit, head).pipe(ignoreReplacements));
});

// Only a round that can cover commits can show that a finding is gone.
const findListing = (record: CurrentRecord, id: string): Finding | undefined => {
  const listed = record.findings.find((finding) => finding.id === id);
  const isCounted = listed?.status !== 'resolved' || isWalkable(record);

  return isCounted ? listed : undefined;
};

// A verdict that is older than the newest round that lists the finding did not settle it. A round
// that read uncommitted changes judged code that no commit holds.
const findVerdict = (records: readonly CurrentRecord[], id: string): RecordedVerdict | undefined =>
  records.find((record) => record.clean && record.independent && Object.hasOwn(record.verdicts, id))
    ?.verdicts[id];

// Rounds can rate one finding differently. The most harmful answer of any round counts, so a later
// round cannot lower the bar.
const combineRatings = (listings: readonly ConfirmedFinding[]) => ({
  rating: listings.map(({ rating }) => rating).reduce(Order.max(byRating), 'low'),
  writeSafety: listings.some(({ writeSafety }) => writeSafety),
  isAdded: listings.some(({ origin }) => origin === 'added'),
});

// Says why a finding that nobody fixed cannot merge, if it cannot.
const describeHarm = (latest: Finding, listings: readonly Finding[]): string | undefined => {
  if (latest.status === 'unsure') {
    return 'unsure';
  }

  const confirmed = listings.filter((listing) => listing.status === 'confirmed');
  const { rating, writeSafety, isAdded } = combineRatings(confirmed);
  const harm = writeSafety ? `${rating} write safety` : rating;

  if (isAdded) {
    return rating === 'low' && !writeSafety ? undefined : `added, ${harm}`;
  }

  return rating === 'high' && writeSafety ? `existing, ${harm}` : undefined;
};

const refuseFixed = (id: string, commit: string, head: string): MergeRefusal => ({
  tag: 'untriaged-finding',
  message: `finding ${quote(id)} was fixed in ${commit}, which ${head} does not hold`,
});

const refuseOpen = (
  id: string,
  records: readonly CurrentRecord[],
  latest: Finding,
): MergeRefusal | undefined => {
  const listings = records.flatMap((record) => record.findings.filter((found) => found.id === id));
  const harm = describeHarm(latest, listings);

  return harm === undefined
    ? undefined
    : {
        tag: 'open-finding',
        message: `finding ${quote(id)} (${harm}) is open; fix it, or a later round must resolve it`,
      };
};

const checkFixCommit = Effect.fn('checkFixCommit')(function* (
  id: string,
  fixed: string,
  { head, replayed }: MergedHead,
): Effect.fn.Return<MergeRefusal | undefined, GitCommandError, Git> {
  const commit = replayed.get(fixed) ?? fixed;

  return (yield* isHeldByHead(commit, head)) ? undefined : refuseFixed(id, commit, head);
});

const isListedOpen = (record: CurrentRecord, id: string): boolean => {
  const listing = findListing(record, id);

  return listing !== undefined && listing.status !== 'resolved';
};

// A resolved finding stays settled only while the head holds the commit that fixed it, so a
// rebase that drops the fix reopens it. A verdict older than the last round that listed the
// finding open does not count, because that round found the earlier fix wanting.
const checkResolved = (
  records: readonly CurrentRecord[],
  id: string,
  merged: MergedHead,
): Effect.Effect<MergeRefusal | undefined, GitCommandError, Git> => {
  const lastOpen = records.findIndex((record) => isListedOpen(record, id));
  const counted = lastOpen === -1 ? records : records.slice(0, lastOpen + 1);
  const verdict = findVerdict(counted, id);

  if (verdict?.verdict === 'incorrect') {
    return Effect.undefined;
  }

  if (verdict?.verdict === 'fixed') {
    return checkFixCommit(id, verdict.commit, merged);
  }

  return Effect.succeed({
    tag: 'untriaged-finding',
    message: `finding ${quote(id)} is resolved, but no clean, independent round names the commit that fixed it`,
  });
};

// `records` runs from the newest round back.
const checkFinding = Effect.fn('checkFinding')(function* (
  records: readonly CurrentRecord[],
  id: string,
  merged: MergedHead,
): Effect.fn.Return<MergeRefusal | undefined, GitCommandError, Git> {
  const newest = records.findIndex((record) => findListing(record, id) !== undefined);
  const listing = records[newest];
  const latest = listing === undefined ? undefined : findListing(listing, id);

  if (latest?.status === 'resolved') {
    return yield* checkResolved(records, id, merged);
  }

  const verdict = findVerdict(records.slice(0, newest + 1), id);

  if (latest === undefined || verdict === undefined) {
    return {
      tag: 'untriaged-finding',
      message: `finding ${quote(id)} has no verdict in a clean, independent round since the last round that lists it`,
    };
  }

  if (verdict.verdict === 'blocked') {
    return { tag: 'blocked-finding', message: `finding ${quote(id)} is blocked` };
  }

  if (verdict.verdict !== 'fixed') {
    return refuseOpen(id, records, latest);
  }

  return yield* checkFixCommit(id, verdict.commit, merged);
});

const refusalOrder: readonly MergeRefusal['tag'][] = [
  'untriaged-finding',
  'blocked-finding',
  'open-finding',
];

const byTag = Order.mapInput(Order.Number, ({ tag }: MergeRefusal) => refusalOrder.indexOf(tag));

// Says why the findings of a chain, from its newest round back, do not allow a merge.
export const findFindingRefusal = Effect.fn('findFindingRefusal')(function* (
  records: readonly ReviewRecord[],
  merged: MergedHead,
): Effect.fn.Return<MergeRefusal | undefined, GitCommandError, Git> {
  const current = records.filter(isCurrent);
  const older = records.find((record) => !isCurrent(record));

  if (older !== undefined) {
    return {
      tag: 'old-record',
      message: `the round ${quote(older.report)} was recorded by an older fyr, without ratings`,
    };
  }

  const ids = new Set(current.flatMap(listFindingIds));
  const checked = yield* Effect.forEach(ids, (id) => checkFinding(current, id, merged));
  const [first] = checked.filter((refusal) => refusal !== undefined).toSorted(byTag);

  return first;
});
