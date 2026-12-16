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

const settledVerdictNames = ['not-worth-changing', 'incorrect', 'blocked'] as const;

const settledVerdict = Schema.Struct({ verdict: Schema.Literals(settledVerdictNames) });

const followUpVerdict = Schema.Struct({
  verdict: Schema.Literal('follow-up'),
  ticket: printableText,
});

const recordedVerdict = Schema.Union([
  Schema.Struct({ verdict: Schema.Literal('fixed'), commit: commitId }),
  followUpVerdict,
  settledVerdict,
]);

const rating = Schema.Literals(['low', 'medium', 'high']);

// `place` is a path from the repository root, with a line number where the finding has one.
const findingPlace = { id: findingId, place: printableText };

const finding = Schema.Union([
  Schema.Struct({
    ...findingPlace,
    status: Schema.Literal('confirmed'),
    rating,
    writeSafety: Schema.Boolean,
    origin: Schema.Literals(['added', 'existing']),
  }),
  Schema.Struct({ ...findingPlace, status: Schema.Literals(['unsure', 'resolved']) }),
]);

const recordFields = {
  report: reportName,
  base: commitId,
  head: commitId,
  from: commitId,
  previous: Schema.NullOr(reportName),
  status: reviewStatus,
  clean: Schema.Boolean,
  // A record without the key cannot show that its review kept its independence.
  independent: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  verdicts: Schema.Record(findingId, recordedVerdict),
};

const currentRecord = Schema.Struct({
  version: Schema.Literal(2),
  ...recordFields,
  findings: Schema.Array(finding),
});

const firstFormat = Effect.succeed(1 as const);
const firstFormatVersion = Schema.Literal(1).pipe(Schema.withDecodingDefaultKey(firstFormat));

// The first format has no version key and holds only the IDs of its findings.
const firstFormatRecord = Schema.Struct({
  version: firstFormatVersion,
  ...recordFields,
  findings: Schema.Array(findingId),
});

export const reviewRecord = Schema.Union([currentRecord, firstFormatRecord]);

// The commit of a `fixed` verdict is any name git resolves, which the record stores in full.
export const verdictsFile = Schema.Record(
  findingId,
  Schema.Union([
    Schema.Struct({ verdict: Schema.Literal('fixed'), commit: printableText }),
    followUpVerdict,
    settledVerdict,
  ]),
);

const hasDistinctIds = Schema.makeFilter((findings: readonly Finding[]) => {
  const ids = new Set(findings.map(({ id }) => id));

  return ids.size === findings.length ? undefined : 'holds a finding ID twice';
});

export const findingsFile = Schema.Array(finding).check(hasDistinctIds);

export type Finding = typeof finding.Type;

export type Rating = typeof rating.Type;

export type CurrentRecord = typeof currentRecord.Type;

export type ReviewRecord = typeof reviewRecord.Type;

export type ReviewStatus = typeof reviewStatus.Type;

export type RecordedVerdict = typeof recordedVerdict.Type;

export type RequestedVerdicts = typeof verdictsFile.Type;

export const isReviewStatus = Schema.is(reviewStatus);

export const isReportName = Schema.is(reportName);

export const isCurrent = (record: ReviewRecord): record is CurrentRecord => record.version === 2;

export const listFindingIds = (record: ReviewRecord): readonly string[] =>
  isCurrent(record) ? record.findings.map(({ id }) => id) : record.findings;

// A round continues only a round of its own base. A merge chain covers only through clean,
// complete, independent records, so one of those wins over the others. Among those, the
// latest round at the head wins: a repeated report takes the next number, as `x.md`, `x-2.md`,
// `x-3.md`. Among equals, the first report name in code point order wins, so the choice never
// depends on the order the folder lists its files in.
export const isWalkable = (record: ReviewRecord): boolean =>
  record.clean && record.status === 'complete' && record.independent;

export const readsWholeRange = (record: Pick<ReviewRecord, 'base' | 'from'>): boolean =>
  record.from === record.base;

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

// A round continues one chain, so a second walkable record at the same head leaves the round it
// continues unclear.
export const listWalkableAt = (
  records: readonly ReviewRecord[],
  range: { base: string; from: string },
): ReviewRecord[] => listRecordsAt(records, range).filter(isWalkable).toSorted(byReport);
