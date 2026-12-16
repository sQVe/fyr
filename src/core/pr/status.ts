import type { BotReview, CheckState, PullRequestFacts } from './gh/gh.ts';

export interface StatusReport {
  text: string;
  isReady: boolean;
}

// `skipped` means that every counted check was skipped or ended neutral, so none of them passed.
export type ChecksState = 'none' | 'failed' | 'pending' | 'skipped' | 'passed';

export type Rebase = 'conflict' | 'behind' | 'none';

export interface CheckRow {
  name: string;
  state: CheckState | 'missing';
  appId?: number;
}

const passingStates: ReadonlySet<string> = new Set(['passed', 'skipped', 'neutral']);

const cleanMergeStates: ReadonlySet<string> = new Set(['CLEAN', 'HAS_HOOKS']);

const listRequiredRows = (facts: PullRequestFacts): CheckRow[] => {
  const reported = facts.checks.filter((check) => check.isRequired);
  const missing = facts.missingCheckNames.map((name): CheckRow => ({ name, state: 'missing' }));

  return [...reported, ...missing];
};

const toRow = (check: CheckRow): CheckRow => {
  const row: CheckRow = { name: check.name, state: check.state };

  if (check.appId !== undefined) {
    row.appId = check.appId;
  }

  return row;
};

export const listCountedChecks = (facts: PullRequestFacts): CheckRow[] => {
  const requiredRows = listRequiredRows(facts);
  const rows = requiredRows.length === 0 ? facts.checks : requiredRows;

  return rows.map(toRow);
};

export const listBlockingChecks = (facts: PullRequestFacts): CheckRow[] =>
  listRequiredRows(facts).map(toRow);

const listCheckReasons = (facts: PullRequestFacts, rows: CheckRow[]): string[] => {
  if (facts.checks.length === 0 && facts.missingCheckNames.length === 0) {
    return ['no check reported on this head'];
  }

  return rows
    .filter((row) => !passingStates.has(row.state))
    .map((row) => `check ${row.state}: ${row.name}`);
};

// A failed check wins over a pending one, because it needs work whatever the others report.
const summarizeRows = (rows: CheckRow[]): ChecksState => {
  const states = rows.map((row) => row.state);

  if (states.length === 0) {
    return 'none';
  }

  if (states.includes('failed')) {
    return 'failed';
  }

  if (!states.every((state) => passingStates.has(state))) {
    return 'pending';
  }

  return states.includes('passed') ? 'passed' : 'skipped';
};

export const summarizeReportedChecks = (facts: PullRequestFacts): ChecksState =>
  summarizeRows(listCountedChecks(facts));

export const hasOnlySkippedChecks = (facts: PullRequestFacts): boolean =>
  summarizeReportedChecks(facts) === 'skipped';

// Skipped checks never report again, so a wait that did not count them as green would never end.
export const isGreen = (facts: PullRequestFacts): boolean =>
  summarizeReportedChecks(facts) === 'passed' || hasOnlySkippedChecks(facts);

const listBotLines = (botReviews: BotReview[]): string[] => {
  if (botReviews.length === 0) {
    return ['Bot reviews: none'];
  }

  return botReviews.map((review) => `Bot review: ${review.state} ${review.login}`);
};

const listChangeRequestLines = (reviewers: string[]): string[] => {
  if (reviewers.length === 0) {
    return ['Changes requested: none'];
  }

  return reviewers.map((reviewer) => `Changes requested by: ${reviewer}`);
};

const listThreadReasons = (unresolvedThreads: number): string[] => {
  if (unresolvedThreads === 0) {
    return [];
  }

  const noun = unresolvedThreads === 1 ? 'thread' : 'threads';

  return [`${unresolvedThreads} unresolved ${noun}`];
};

// A branch that is behind its base needs an update only when a rule asks for one.
const needsBaseUpdate = (facts: PullRequestFacts): boolean =>
  facts.mergeState === 'BEHIND' && facts.requiresUpToDateBranch;

const isNonPassingOptionalCheck = (check: PullRequestFacts['checks'][number]): boolean =>
  !check.isRequired && !passingStates.has(check.state);

export const isConflicting = (facts: PullRequestFacts): boolean =>
  facts.mergeable === 'CONFLICTING' || facts.mergeState === 'DIRTY';

// Why the head must move onto the base branch before it can merge.
export const findRebase = (facts: PullRequestFacts): Rebase => {
  if (isConflicting(facts)) {
    return 'conflict';
  }

  return needsBaseUpdate(facts) ? 'behind' : 'none';
};

const areRequiredChecksPassing = (rows: CheckRow[]): boolean =>
  rows.every((row) => passingStates.has(row.state));

const listMergeReasons = (facts: PullRequestFacts): string[] => {
  const { mergeState } = facts;
  const isOptionallyBehind = mergeState === 'BEHIND' && !needsBaseUpdate(facts);

  const hasNonPassingOptionalCheck = facts.checks.some(isNonPassingOptionalCheck);

  const allRequiredChecksPassed = areRequiredChecksPassing(listBlockingChecks(facts));

  const optionalChecksCauseUnstable =
    mergeState === 'UNSTABLE' && hasNonPassingOptionalCheck && allRequiredChecksPassed;

  const allowsMerge =
    cleanMergeStates.has(mergeState) || isOptionallyBehind || optionalChecksCauseUnstable;

  if (!allowsMerge) {
    return [`merge state is ${mergeState}`];
  }

  return facts.mergeable === 'CONFLICTING' ? ['GitHub cannot merge the branch'] : [];
};

// A reader splits the output on line feeds, so a name must not start a line of its own.
export const onOneLine = (line: string): string => line.replaceAll(/[\r\n]+/gu, ' ');

const sortLines = (lines: string[]): string[] => lines.map(onOneLine).toSorted();

const listReasons = (facts: PullRequestFacts, rows: CheckRow[]): string[] => {
  const draftReasons = facts.isDraft ? ['draft'] : [];

  const pendingBotReasons = facts.botReviews
    .filter((review) => review.state === 'pending')
    .map((review) => `bot review pending: ${review.login}`);

  const changeRequestReasons = facts.changesRequestedBy.map(
    (reviewer) => `changes requested by ${reviewer}`,
  );

  return [
    ...draftReasons,
    ...sortLines(listCheckReasons(facts, rows)),
    ...sortLines(pendingBotReasons),
    ...listThreadReasons(facts.unresolvedThreads),
    ...sortLines(changeRequestReasons),
    ...listMergeReasons(facts),
  ];
};

// Each reason that keeps a pull request from being ready to merge. None means ready.
export const listBlockers = (facts: PullRequestFacts): string[] =>
  listReasons(facts, listBlockingChecks(facts));

export const describeStatus = (facts: PullRequestFacts): StatusReport => {
  const countsEveryCheck = listRequiredRows(facts).length === 0;

  const countedLine = countsEveryCheck ? 'Checks: no required check visible' : 'Checks: required';
  const checksLine = hasOnlySkippedChecks(facts) ? `${countedLine}, none passed` : countedLine;

  const rows = listCountedChecks(facts);
  const blockingRows = listBlockingChecks(facts);
  const hasNonPassingOptionalCheck = facts.checks.some(isNonPassingOptionalCheck);
  const allRequiredChecksPassed = areRequiredChecksPassing(blockingRows);

  const checkLines = rows.map((row) => `Check: ${row.state} ${row.name}`);

  const optionalChecksExplainUnstable = hasNonPassingOptionalCheck && allRequiredChecksPassed;

  const showOptionalFailures =
    facts.mergeState === 'UNSTABLE' && blockingRows.length > 0 && optionalChecksExplainUnstable;

  const optionalFailureLines = showOptionalFailures
    ? facts.checks
        .filter(isNonPassingOptionalCheck)
        .map((check) => `Check: ${check.state} ${check.name}`)
    : [];

  const reasons = listReasons(facts, blockingRows);
  const isReady = reasons.length === 0;
  const verdict = isReady ? 'ready' : `not ready: ${reasons.join('; ')}`;

  const lines = [
    `Head: ${facts.head}`,
    `Draft: ${facts.isDraft ? 'yes' : 'no'}`,
    checksLine,
    ...sortLines([...checkLines, ...optionalFailureLines]),
    ...sortLines(listBotLines(facts.botReviews)),
    `Threads: ${facts.unresolvedThreads} unresolved`,
    ...sortLines(listChangeRequestLines(facts.changesRequestedBy)),
    `Merge state: ${facts.mergeState}`,
    `Mergeable: ${facts.mergeable}`,
    `Ready: ${verdict}`,
  ];

  const text = lines.map(onOneLine).join('\n');

  return { text, isReady };
};
