import type { BotReview, Check, CheckState, PullRequestFacts } from './gh.ts';

export interface StatusReport {
  text: string;
  isReady: boolean;
}

interface CheckRow {
  name: string;
  state: CheckState | 'missing';
}

const passingStates: ReadonlySet<string> = new Set(['passed', 'skipped', 'neutral']);

const cleanMergeStates: ReadonlySet<string> = new Set(['CLEAN', 'HAS_HOOKS']);

const listRequiredRows = (requiredNames: string[], checks: Check[]): CheckRow[] => {
  const reported = checks.filter((check) => requiredNames.includes(check.name));
  const reportedNames = new Set(reported.map((check) => check.name));

  const missing = requiredNames
    .filter((name) => !reportedNames.has(name))
    .map((name): CheckRow => ({ name, state: 'missing' }));

  return [...reported, ...missing];
};

const listCheckReasons = (rows: CheckRow[]): string[] => {
  if (rows.length === 0) {
    return ['no check reported on this head'];
  }

  return rows
    .filter((row) => !passingStates.has(row.state))
    .map((row) => `check ${row.state}: ${row.name}`);
};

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

const listMergeReasons = (mergeState: string): string[] =>
  cleanMergeStates.has(mergeState) ? [] : [`merge state is ${mergeState}`];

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
    ...listCheckReasons(rows).toSorted(),
    ...pendingBotReasons.toSorted(),
    ...listThreadReasons(facts.unresolvedThreads),
    ...changeRequestReasons.toSorted(),
    ...listMergeReasons(facts.mergeState),
  ];
};

export const describeStatus = (facts: PullRequestFacts): StatusReport => {
  const countsEveryCheck = facts.requiredCheckNames.length === 0;

  const checksLine = countsEveryCheck
    ? 'Checks: all, the base branch requires none'
    : 'Checks: required';

  const rows = countsEveryCheck
    ? facts.checks
    : listRequiredRows(facts.requiredCheckNames, facts.checks);

  const checkLines = rows.map((row) => `Check: ${row.state} ${row.name}`);
  const reasons = listReasons(facts, rows);
  const isReady = reasons.length === 0;
  const verdict = isReady ? 'ready' : `not ready: ${reasons.join('; ')}`;

  const lines = [
    `Head: ${facts.head}`,
    `Draft: ${facts.isDraft ? 'yes' : 'no'}`,
    checksLine,
    ...checkLines.toSorted(),
    ...listBotLines(facts.botReviews).toSorted(),
    `Threads: ${facts.unresolvedThreads} unresolved`,
    ...listChangeRequestLines(facts.changesRequestedBy).toSorted(),
    `Merge state: ${facts.mergeState}`,
    `Mergeable: ${facts.mergeable}`,
    `Ready: ${verdict}`,
  ];

  return { text: `${lines.join('\n')}\n`, isReady };
};
