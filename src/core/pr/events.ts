import { Effect } from 'effect';

import type {
  Activity,
  BaseChanges,
  BotReview,
  PullRequestFacts,
  PullRequestState,
} from './gh/gh.ts';
import { findRebase, isConflicting, listCountedChecks, onOneLine } from './status.ts';
import type { CheckRow } from './status.ts';

export interface Snapshot {
  head: string;
  baseHead: string | undefined;
  state: PullRequestState;
  mergeState: string;
  checks: CheckRow[];
  botReviewIds: string[];
  activityIds: string[];
}

export interface ReadReport {
  // The events of the read, then each problem that none of its events names.
  lines: string[];
  hasEvents: boolean;
  // A problem needs action for as long as it lasts, so it counts on every read. A comment, review
  // or reply needs action once, as the event of the read that finds it. A pull request that merged
  // or closed needs no action.
  needsAction: boolean;
}

export interface BaseMove {
  earlierHead: string;
  head: string;
}

// Lists the files that the base branch changed in `move`.
export type ListBaseChanges<Failure, Services> = (
  move: BaseMove,
) => Effect.Effect<BaseChanges, Failure, Services>;

const unfinishedStates: ReadonlySet<string> = new Set(['pending', 'missing']);

const reportedMergeStates: ReadonlySet<string> = new Set(['BEHIND', 'DIRTY']);

export const takeSnapshot = (facts: PullRequestFacts): Snapshot => ({
  head: facts.head,
  baseHead: facts.baseHead,
  state: facts.state,
  mergeState: facts.mergeState,
  checks: listCountedChecks(facts),
  botReviewIds: facts.botReviews.flatMap((review) => review.reviewIdsOnHead),
  activityIds: facts.activityByOthers.map((entry) => entry.id),
});

// A first watcher has no earlier read to compare with, so it starts from what it reads now. It
// still reports a pull request that is no longer open.
export const takeStartSnapshot = (facts: PullRequestFacts): Snapshot => ({
  ...takeSnapshot(facts),
  state: 'open',
});

// A bot that is asked has not finished its review. A review that it first shows while it is asked
// stays out of the snapshot, so the read that finds the bot asked no longer reports it. A review
// that the read before already showed stays in.
const listShownReviewIds = (earlierReviewIds: string[], review: BotReview): string[] =>
  review.state === 'pending'
    ? review.reviewIdsOnHead.filter((id) => earlierReviewIds.includes(id))
    : review.reviewIdsOnHead;

export const takeNextSnapshot = (previous: Snapshot, facts: PullRequestFacts): Snapshot => ({
  ...takeSnapshot(facts),
  botReviewIds: facts.botReviews.flatMap((review) =>
    listShownReviewIds(previous.botReviewIds, review),
  ),
});

const isFinished = (row: CheckRow): boolean => !unfinishedStates.has(row.state);

const allFinished = (rows: CheckRow[]): boolean => rows.length > 0 && rows.every(isFinished);

const listHeadEvents = (previous: Snapshot, facts: PullRequestFacts): string[] =>
  previous.head === facts.head ? [] : [`Head: ${facts.head}`];

const describeCheck = (row: CheckRow): string => onOneLine(`Check: ${row.state} ${row.name}`);

// Two apps can each report a check of one name, so a result belongs to a name and an app, and
// each such result gets its own line.
const nameResult = (row: CheckRow): string =>
  JSON.stringify([row.name, row.appId ?? null, row.state]);

const describeResults = (rows: CheckRow[]): string[] => {
  const linesByResult = new Map(rows.map((row) => [nameResult(row), describeCheck(row)]));

  return [...linesByResult.values()].toSorted();
};

const listNewRows = (earlierRows: CheckRow[], rows: CheckRow[]): CheckRow[] => {
  const earlierResults = new Set(earlierRows.map(nameResult));

  return rows.filter((row) => isFinished(row) && !earlierResults.has(nameResult(row)));
};

const listCheckEvents = (earlierRows: CheckRow[], rows: CheckRow[]): string[] =>
  describeResults(listNewRows(earlierRows, rows));

const listFinishedEvents = (earlierRows: CheckRow[], rows: CheckRow[]): string[] => {
  const finishedNow = allFinished(rows) && !allFinished(earlierRows);

  return finishedNow ? ['Checks: finished'] : [];
};

// A bot that is asked again keeps its earlier review of the head, and only a review that the read
// before did not show says that it finished again. Each such review gets its own line.
const listBotEvents = (earlierReviewIds: string[], botReviews: BotReview[]): string[] => {
  const finishedReviews = botReviews.filter((review) => review.state === 'this-head');

  const loginsOfNewReviews = finishedReviews.flatMap((review) => {
    const newIds = review.reviewIdsOnHead.filter((id) => !earlierReviewIds.includes(id));

    return newIds.map(() => review.login);
  });

  return loginsOfNewReviews.toSorted().map((login) => `Bot review: this-head ${login}`);
};

const describeActivity = (entry: Activity): string => {
  if (entry.kind === 'review') {
    return `Review: ${entry.state} ${entry.login}`;
  }

  return entry.kind === 'comment' ? `Comment: ${entry.login}` : `Reply: ${entry.login}`;
};

const listNewActivity = (previous: Snapshot, facts: PullRequestFacts): Activity[] => {
  const earlierIds = new Set(previous.activityIds);

  return facts.activityByOthers.filter((entry) => !earlierIds.has(entry.id));
};

const listActivityEvents = (previous: Snapshot, facts: PullRequestFacts): string[] =>
  listNewActivity(previous, facts).map((entry) => describeActivity(entry));

const unknownMoveLine = 'Base: moved';

const describeBaseMove = (changedFiles: string[], baseChanges: BaseChanges): string | undefined => {
  if (baseChanges.outcome === 'unknown') {
    return unknownMoveLine;
  }

  const touchedFiles = changedFiles.filter((path) => baseChanges.files.includes(path));

  return touchedFiles.length === 0
    ? undefined
    : `${unknownMoveLine}, touches ${touchedFiles.length} files`;
};

// The base branch moved when both reads know its head and the heads differ. A merge moves the
// base branch too, so a pull request that ended reports no move.
const findBaseMove = (previous: Snapshot, facts: PullRequestFacts): BaseMove | undefined => {
  const earlierHead = previous.baseHead;
  const head = facts.baseHead;

  if (facts.state !== 'open' || earlierHead === undefined || head === undefined) {
    return undefined;
  }

  return earlierHead === head ? undefined : { earlierHead, head };
};

// A move matters to the pull request when it changes a file that the pull request changes too, or
// when the files of either are unknown. It needs no action: a branch that must be up to date shows
// as `BEHIND`. Without the files of the pull request, the files of the move decide nothing, so none
// are asked for.
const listBaseEvents = <Failure, Services>(
  previous: Snapshot,
  facts: PullRequestFacts,
  listBaseChanges: ListBaseChanges<Failure, Services>,
): Effect.Effect<string[], Failure, Services> => {
  const move = findBaseMove(previous, facts);

  if (move === undefined) {
    return Effect.succeed([]);
  }

  const { changedFiles } = facts;

  if (changedFiles === undefined) {
    return Effect.succeed([unknownMoveLine]);
  }

  return Effect.map(listBaseChanges(move), (baseChanges) => {
    const line = describeBaseMove(changedFiles, baseChanges);

    return line === undefined ? [] : [line];
  });
};

const hasMergeProblem = (facts: PullRequestFacts): boolean => findRebase(facts) !== 'none';

const describeMergeState = (facts: PullRequestFacts): string => `Merge state: ${facts.mergeState}`;

// GitHub can report a clean merge state for a branch it cannot merge.
const describeMergeProblem = (facts: PullRequestFacts): string => {
  const isHiddenConflict = isConflicting(facts) && facts.mergeState !== 'DIRTY';

  return isHiddenConflict ? 'Mergeable: CONFLICTING' : describeMergeState(facts);
};

const listMergeEvents = (previous: Snapshot, facts: PullRequestFacts): string[] => {
  const changed = previous.mergeState !== facts.mergeState;

  if (!changed || !reportedMergeStates.has(facts.mergeState)) {
    return [];
  }

  return [describeMergeState(facts)];
};

const listStateEvents = (previous: Snapshot, facts: PullRequestFacts): string[] => {
  const ended = facts.state !== 'open' && previous.state !== facts.state;

  return ended ? [`State: ${facts.state}`] : [];
};

// Checks and bot reviews belong to one head, so on a new head each of them counts as new.
const listEarlierRows = (previous: Snapshot, facts: PullRequestFacts): CheckRow[] =>
  previous.head === facts.head ? previous.checks : [];

const listEarlierReviewIds = (previous: Snapshot, facts: PullRequestFacts): string[] =>
  previous.head === facts.head ? previous.botReviewIds : [];

export const listEvents = <Failure, Services>(
  previous: Snapshot,
  facts: PullRequestFacts,
  listBaseChanges: ListBaseChanges<Failure, Services>,
): Effect.Effect<string[], Failure, Services> => {
  const earlierRows = listEarlierRows(previous, facts);
  const earlierReviewIds = listEarlierReviewIds(previous, facts);
  const rows = listCountedChecks(facts);

  return Effect.map(listBaseEvents(previous, facts, listBaseChanges), (baseEvents) => [
    ...listHeadEvents(previous, facts),
    ...listCheckEvents(earlierRows, rows),
    ...listFinishedEvents(earlierRows, rows),
    ...listBotEvents(earlierReviewIds, facts.botReviews),
    ...listActivityEvents(previous, facts),
    ...baseEvents,
    ...listMergeEvents(previous, facts),
    ...listStateEvents(previous, facts),
  ]);
};

const listFailedRows = (facts: PullRequestFacts): CheckRow[] =>
  listCountedChecks(facts).filter((row) => row.state === 'failed');

// The problems of an open pull request that no event of the read names: each failed check that
// did not fail since the read before, and a merge state that did not change.
const listLastingProblems = (previous: Snapshot, facts: PullRequestFacts): string[] => {
  if (facts.state !== 'open') {
    return [];
  }

  const earlierRows = listEarlierRows(previous, facts);
  const newRows = listNewRows(earlierRows, listCountedChecks(facts));
  const newResults = new Set(newRows.map(nameResult));
  const lastingRows = listFailedRows(facts).filter((row) => !newResults.has(nameResult(row)));
  const mergeStateLasts = hasMergeProblem(facts) && listMergeEvents(previous, facts).length === 0;
  const mergeLines = mergeStateLasts ? [describeMergeProblem(facts)] : [];

  return [...describeResults(lastingRows), ...mergeLines];
};

const isActionNeeded = (previous: Snapshot, facts: PullRequestFacts): boolean => {
  const hasProblem = listFailedRows(facts).length > 0 || hasMergeProblem(facts);
  const hasNewActivity = listNewActivity(previous, facts).length > 0;
  const hasCause = hasProblem || hasNewActivity;

  return facts.state === 'open' && hasCause;
};

export const reportRead = <Failure, Services>(
  previous: Snapshot,
  facts: PullRequestFacts,
  listBaseChanges: ListBaseChanges<Failure, Services>,
): Effect.Effect<ReadReport, Failure, Services> =>
  Effect.map(listEvents(previous, facts, listBaseChanges), (events) => ({
    lines: [...events, ...listLastingProblems(previous, facts)],
    hasEvents: events.length > 0,
    needsAction: isActionNeeded(previous, facts),
  }));
