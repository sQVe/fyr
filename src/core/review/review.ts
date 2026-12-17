import { join } from 'node:path';

import { Effect, FileSystem } from 'effect';
import type { PlatformError } from 'effect';

import { Git, ignoreReplacements, isAncestor, isCheckoutAt, resolveCommit } from '../git.ts';
import type { GitCommandError } from '../git.ts';
import { findMergeRefusal } from './merge.ts';
import { checkOrigins } from './origins.ts';
import { choosePrevious, listWalkableAt, readsWholeRange } from './record.ts';
import type { Finding, ReviewRecord, ReviewStatus } from './record.ts';
import { quote, refuse, refuseAny } from './refusal.ts';
import type { ReviewRefusal, ReviewRefusedError } from './refusal.ts';
import { findReportName, readReportRange } from './report.ts';
import type { MergeRefusal } from './settlement.ts';
import {
  holdRecordLock,
  readAllRecords,
  readRecord,
  reviewFolder,
  walkChain,
  writeRecord,
} from './store.ts';
import type { ReviewError, ReviewFileError, ReviewServices } from './store.ts';

export interface RecordRequest {
  report: string;
  base: string;
  head: string;
  from: string;
  // The report of the round before a whole-range one, whose findings that round answers.
  previous?: string;
  status: ReviewStatus;
  independent: boolean;
  findings: readonly Finding[];
}

interface CommitRange {
  base: string;
  head: string;
  from: string;
}

export { findMergeRefusal };
export type { MergeRefusal } from './settlement.ts';
export { isReviewStatus } from './record.ts';
export { quote, ReviewRefusedError } from './refusal.ts';
export { readFindingsFile, readVerdictsFile } from './store.ts';
export type { ReviewError, ReviewFileError, ReviewServices } from './store.ts';
export { recordVerdicts } from './verdicts.ts';

const requireCommit = Effect.fn('requireCommit')(function* (
  option: string,
  name: string,
): Effect.fn.Return<string, ReviewRefusedError | GitCommandError, Git> {
  const commit = yield* resolveCommit(name);

  if (commit === undefined) {
    return yield* refuse({
      tag: 'unknown-commit',
      message: `${option} ${quote(name)} names no commit`,
    });
  }

  return commit;
});

const resolveRange = Effect.fn('resolveRange')(function* (
  request: RecordRequest,
): Effect.fn.Return<CommitRange, ReviewRefusedError | GitCommandError, Git> {
  const base = yield* requireCommit('--base', request.base);
  const head = yield* requireCommit('--head', request.head);
  const from = yield* requireCommit('--from', request.from);

  return { base, head, from };
});

// A record vouches for the range it names, so the report must be the review of that range. Returns
// whether the report reviewed uncommitted changes, which no commit holds.
const checkReportRange = (
  report: string,
  { base, head }: CommitRange,
): Effect.Effect<boolean, ReviewRefusedError> => {
  const named = readReportRange(report);

  if (named === undefined) {
    return refuse({
      tag: 'report-not-range',
      message: `the report ${quote(report)} is not named <base>..<head>.md with full commit IDs`,
    });
  }

  if (named.base !== base || named.head !== head) {
    return refuse({
      tag: 'report-range-mismatch',
      message:
        `the report ${quote(report)} is named for ${named.base}..${named.head}, not for ` +
        `--base ${base} and --head ${head}`,
    });
  }

  return Effect.succeed(named.isDirty);
};

const checkAncestry = Effect.fn('checkAncestry')(function* ({
  base,
  head,
  from,
}: CommitRange): Effect.fn.Return<void, ReviewRefusedError | GitCommandError, Git> {
  const refusals: ReviewRefusal[] = [];

  if (!(yield* isAncestor(base, head))) {
    refusals.push({
      tag: 'base-not-ancestor',
      message: `--base ${base} is not an ancestor of --head ${head}`,
    });
  }

  if (!(yield* isAncestor(from, head))) {
    refusals.push({
      tag: 'from-not-ancestor',
      message: `--from ${from} is not an ancestor of --head ${head}`,
    });
  }

  yield* refuseAny(refusals);
});

// A whole-range round covers its range alone. It names an earlier round, of any base, only to answer
// its findings, and the caller says which one, because the numbers of the findings come from it.
const findAnswered = Effect.fn('findAnswered')(function* (
  folder: string,
  previous: string | undefined,
): Effect.fn.Return<
  string | null,
  ReviewRefusedError | ReviewFileError | PlatformError.PlatformError,
  FileSystem.FileSystem
> {
  if (previous === undefined) {
    return null;
  }

  const report = yield* findReportName(folder, previous);

  const record = yield* readRecord(folder, report);

  if (record === undefined) {
    return yield* refuse({
      tag: 'unknown-previous',
      message: `--previous ${quote(report)} has no review record; leave --previous out`,
    });
  }

  const chain = yield* walkChain(folder, record);

  if (chain.end !== 'root') {
    return yield* refuse({
      tag: 'broken-chain',
      message:
        `the chain of --previous ${quote(report)} breaks at ${quote(chain.previous)}; leave ` +
        '--previous out',
    });
  }

  return report;
});

// Another round than a whole-range one continues a round of its own base, and only one walkable
// record may end at its `from`.
const findPrevious = Effect.fn('findPrevious')(function* (
  folder: string,
  range: CommitRange,
  named: string | undefined,
): Effect.fn.Return<
  string | null,
  ReviewRefusedError | ReviewFileError | GitCommandError | PlatformError.PlatformError,
  Git | FileSystem.FileSystem
> {
  if (readsWholeRange(range)) {
    return yield* findAnswered(folder, named);
  }

  if (named !== undefined) {
    return yield* refuse({
      tag: 'unexpected-previous',
      message:
        '--previous is only for a round whose --from is --base; --from names the round before',
    });
  }

  const records = yield* readAllRecords(folder);

  const walkable = listWalkableAt(records, range);

  if (walkable.length > 1) {
    const reports = walkable.map((record) => quote(record.report));
    const listed = `${reports.slice(0, -1).join(', ')} and ${reports.at(-1) ?? ''}`;

    return yield* refuse({
      tag: 'ambiguous-from',
      message:
        `--from ${range.from} is the head of more than one clean, complete, independent review record of ` +
        `--base ${range.base}: ${listed}; record a whole-range round`,
    });
  }

  const previous = choosePrevious(records, range);

  if (previous === undefined) {
    return yield* refuse({
      tag: 'unknown-from',
      message:
        `--from ${range.from} is not --base, and no review record of --base ${range.base} has it ` +
        'as its head',
    });
  }

  if (!previous.clean) {
    return yield* refuse({
      tag: 'unclean-from',
      message:
        `--from ${range.from} is the head of a review record that is not clean, ` +
        `${quote(previous.report)}; record a whole-range round`,
    });
  }

  // A chain with a gap or a loop hides findings, and a round that continues it would hide them too.
  const chain = yield* walkChain(folder, previous);

  if (chain.end !== 'root') {
    return yield* refuse({
      tag: 'broken-chain',
      message:
        `the chain of --from ${range.from}, ${quote(previous.report)}, breaks at ` +
        `${quote(chain.previous)}; record a whole-range round`,
    });
  }

  return previous.report;
});

// fyr reads commits without replacements or grafts, but a review helper's plain git reads follow
// them, so the helper may have read another history than the one a push sends.
const hasReplacedHistory = Effect.fn('hasReplacedHistory')(function* (): Effect.fn.Return<
  boolean,
  GitCommandError | PlatformError.PlatformError,
  Git | FileSystem.FileSystem
> {
  const git = yield* Git;
  const fileSystem = yield* FileSystem.FileSystem;
  const replacements = yield* git.run(['for-each-ref', '--count=1', 'refs/replace/']);

  if (replacements !== '') {
    return true;
  }

  const commonFolder = yield* git.run(['rev-parse', '--path-format=absolute', '--git-common-dir']);

  return yield* fileSystem.exists(join(commonFolder.trimEnd(), 'info', 'grafts'));
});

export const recordReview: (
  request: RecordRequest,
) => Effect.Effect<ReviewRecord, ReviewError, ReviewServices> = Effect.fn('recordReview')(
  function* (request: RecordRequest) {
    const folder = yield* reviewFolder;
    const report = yield* findReportName(folder, request.report);
    const range = yield* resolveRange(request);

    const isDirtyReport = yield* checkReportRange(report, range);

    yield* checkAncestry(range);
    yield* checkOrigins(request.findings, range);
    yield* holdRecordLock(folder, report);

    if ((yield* readRecord(folder, report)) !== undefined) {
      return yield* refuse({
        tag: 'record-exists',
        message: `the report ${quote(report)} already has a record`,
      });
    }

    const previous = yield* findPrevious(folder, range, request.previous);

    // A record that is not clean ends its chain for the merge check, so a round recorded after a
    // fix or an edit is refused while the caller can still record it at its head. The check runs
    // after the record scan, right before the write, so a checkout that moves during the scan is
    // refused.
    if (!isDirtyReport && !(yield* isCheckoutAt(range.head))) {
      return yield* refuse({
        tag: 'checkout-not-at-head',
        message:
          `the checkout is not --head ${range.head} with no change; check out --head with no ` +
          'change, untracked file or file git assumes unchanged or skips, and record the round ' +
          'before any fix or edit',
      });
    }

    const record = {
      version: 2 as const,
      report,
      ...range,
      previous,
      status: request.status,
      clean: !isDirtyReport && !(yield* hasReplacedHistory()),
      independent: request.independent,
      findings: request.findings,
      verdicts: {},
    };

    yield* writeRecord(folder, record);

    return record;
  },
  Effect.scoped,
  ignoreReplacements,
);

// Says why the records do not let the range merge, by the check that `fyr pr merge` runs.
export const readReviewStatus = Effect.fn('readReviewStatus')(function* (range: {
  base: string;
  head: string;
}): Effect.fn.Return<
  MergeRefusal | undefined,
  ReviewRefusedError | ReviewFileError | GitCommandError | PlatformError.PlatformError,
  Git | FileSystem.FileSystem
> {
  const base = yield* requireCommit('--base', range.base);
  const head = yield* requireCommit('--head', range.head);

  return yield* findMergeRefusal({ base, head });
}, ignoreReplacements);
