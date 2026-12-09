import { Order, Schema } from 'effect';

import { commitIdPattern } from '../git.ts';

const commitId = Schema.String.check(Schema.isPattern(commitIdPattern));

// A report is a Markdown file in the review folder, so its name holds no slash.
const reportName = Schema.String.check(Schema.isPattern(/^[^/]*\.md$/u));

const findingId = Schema.NonEmptyString;

const reviewStatus = Schema.Literals(['complete', 'incomplete']);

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
  findings: Schema.Array(findingId),
  verdicts: Schema.Record(findingId, recordedVerdict),
});

// The commit of a `fixed` verdict is any name git resolves, which the record stores in full.
export const verdictsFile = Schema.Record(
  findingId,
  Schema.Union([
    Schema.Struct({ verdict: Schema.Literal('fixed'), commit: Schema.NonEmptyString }),
    settledVerdict,
  ]),
);

export const findingsFile = Schema.Array(findingId).check(Schema.isUnique());

export type ReviewRecord = typeof reviewRecord.Type;

export type ReviewStatus = typeof reviewStatus.Type;

export type RecordedVerdict = typeof recordedVerdict.Type;

export type RequestedVerdicts = typeof verdictsFile.Type;

export const isReviewStatus = Schema.is(reviewStatus);

export const isReportName = Schema.is(reportName);

// The merge check walks only clean, complete records, so one of those wins over the others. Among
// equals, the first report name in code point order wins, so the choice never depends on the order
// the folder lists its files in.
const isWalkable = (record: ReviewRecord): boolean => record.clean && record.status === 'complete';

const byWalkable = Order.mapInput(Order.Boolean, (record: ReviewRecord) => !isWalkable(record));

const byReport = Order.mapInput(Order.String, (record: ReviewRecord) => record.report);

export const choosePrevious = (
  records: readonly ReviewRecord[],
  from: string,
): ReviewRecord | undefined => {
  const candidates = records.filter((record) => record.head === from);
  const [chosen] = candidates.toSorted(Order.combine(byWalkable, byReport));

  return chosen;
};
