import { Effect, Order, Schema } from 'effect';

import { commitIdPattern } from '../git.ts';

const commitId = Schema.String.check(Schema.isPattern(commitIdPattern));

// A report is a Markdown file in the review folder, so its name holds no slash.
const reportName = Schema.String.check(Schema.isPattern(/^[^/]*\.md$/u));

// A finding ID or a commit name of an input file is printed in refusals and stop lines, so a
// control character, such as a line feed that would start a false line, is refused. A NUL would
// also stop the git call that resolves a commit name.
const printableText = Schema.NonEmptyString.check(Schema.isPattern(/^\P{Cc}+$/u));

const findingId = printableText;

const reviewStatus = Schema.Literals(['complete', 'incomplete']);

const reviewIndependence = Schema.Literals(['kept', 'lost']);

const settledVerdictNames = ['not-worth-changing', 'incorrect', 'blocked'] as const;

const settledVerdict = Schema.Struct({ verdict: Schema.Literals(settledVerdictNames) });

const recordedVerdict = Schema.Union([
  Schema.Struct({ verdict: Schema.Literal('fixed'), commit: commitId }),
  settledVerdict,
]);

export const reviewRecord = Schema.Struct({
  report: reportName,
  base: commitId,
  head: commitId,
  from: commitId,
  previous: Schema.NullOr(reportName),
  status: reviewStatus,
  clean: Schema.Boolean,
  // A record without the key cannot show that its review kept its independence.
  independent: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  findings: Schema.Array(findingId),
  verdicts: Schema.Record(findingId, recordedVerdict),
});

// The commit of a `fixed` verdict is any name git resolves, which the record stores in full.
export const verdictsFile = Schema.Record(
  findingId,
  Schema.Union([
    Schema.Struct({ verdict: Schema.Literal('fixed'), commit: printableText }),
    settledVerdict,
  ]),
);

export const findingsFile = Schema.Array(findingId).check(Schema.isUnique());

export type ReviewRecord = typeof reviewRecord.Type;

export type ReviewStatus = typeof reviewStatus.Type;

export type RecordedVerdict = typeof recordedVerdict.Type;

export type RequestedVerdicts = typeof verdictsFile.Type;

export const isReviewStatus = Schema.is(reviewStatus);

export const isReviewIndependence = Schema.is(reviewIndependence);

export const isReportName = Schema.is(reportName);

// A round continues only a round of its own base. The merge check starts and continues chains only
// at clean, complete, independent records, so one of those wins over the others. Among those, the
// latest round at the head wins: a repeated report takes the next number, as `x.md`, `x-2.md`,
// `x-3.md`. Among equals, the first report name in code point order wins, so the choice never
// depends on the order the folder lists its files in.
export const isWalkable = (record: ReviewRecord): boolean =>
  record.clean && record.status === 'complete' && record.independent;

const repeatPattern = /-(?<round>[1-9]\d*)\.md$/u;

const findRound = (report: string): number => {
  const round = repeatPattern.exec(report)?.groups?.['round'];

  return round === undefined ? 1 : Number(round);
};

const byWalkable = Order.mapInput(Order.Boolean, (record: ReviewRecord) => !isWalkable(record));

const byLatestRound = Order.mapInput(Order.flip(Order.Number), (record: ReviewRecord) =>
  findRound(record.report),
);

const byReport = Order.mapInput(Order.String, (record: ReviewRecord) => record.report);

const byPreference = Order.combineAll([byWalkable, byLatestRound, byReport]);

export const choosePreferred = (records: readonly ReviewRecord[]): ReviewRecord | undefined => {
  const [chosen] = records.toSorted(byPreference);

  return chosen;
};

const listRecordsAt = (
  records: readonly ReviewRecord[],
  { base, from }: { base: string; from: string },
): ReviewRecord[] => records.filter((record) => record.base === base && record.head === from);

export const choosePrevious = (
  records: readonly ReviewRecord[],
  range: { base: string; from: string },
): ReviewRecord | undefined => {
  const atHead = listRecordsAt(records, range);

  return choosePreferred(atHead);
};

// A round continues one chain, so a second clean, complete, independent record at the same head
// leaves the round it continues unclear.
export const listWalkableAt = (
  records: readonly ReviewRecord[],
  range: { base: string; from: string },
): ReviewRecord[] => listRecordsAt(records, range).filter(isWalkable).toSorted(byReport);
