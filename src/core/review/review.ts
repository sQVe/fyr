import { join } from 'node:path';

import { Effect, FileSystem, Schema } from 'effect';
import type { PlatformError } from 'effect';
import type { SecureRandom } from 'effect/crypto';

import { Git, ignoreReplacements, isAncestor, isCheckoutAt, resolveCommit } from '../git.ts';
import type { GitCommandError } from '../git.ts';
import { holdLock } from '../lock.ts';
import type { Lock } from '../lock.ts';
import { findMergeRefusal } from './merge.ts';
import {
  choosePreferred,
  choosePrevious,
  listFindingIds,
  listWalkableAt,
  readsWholeRange,
} from './record.ts';
import type {
  Finding,
  RecordedVerdict,
  RequestedVerdicts,
  ReviewRecord,
  ReviewStatus,
} from './record.ts';
import { quote, refuse, refuseAny } from './refusal.ts';
import type { ReviewRefusal, ReviewRefusedError } from './refusal.ts';
import { findReportName, readReportRange } from './report.ts';
import type { MergeRefusal } from './settlement.ts';
import {
  nameRecordLock,
  readAllRecords,
  readRecord,
  reviewFolder,
  walkChain,
  writeRecord,
} from './store.ts';
import type { ReviewFileError } from './store.ts';

export interface RecordRequest {
  report: string;
  base: string;
  head: string;
  from: string;
  status: ReviewStatus;
  independent: boolean;
  findings: readonly Finding[];
}

export interface VerdictsRequest {
  report: string;
  verdicts: RequestedVerdicts;
}

export type ReviewError =
  | GitCommandError
  | ReviewFileError
  | ReviewLockError
  | ReviewRefusedError
  | PlatformError.PlatformError;

export type ReviewServices = Git | FileSystem.FileSystem | Lock | SecureRandom.SecureRandom;

type CheckedVerdict = { recorded: RecordedVerdict } | { refusal: ReviewRefusal };

interface CommitRange {
  base: string;
  head: string;
  from: string;
}

class ReviewLockError extends Schema.TaggedError<
  ReviewLockError,
  { readonly brand: unique symbol }
>()('ReviewLockError', { message: Schema.String }) {}

export { findMergeRefusal };
export type { MergeRefusal } from './settlement.ts';
export { isReviewStatus } from './record.ts';
export { quote, ReviewRefusedError } from './refusal.ts';
export { readFindingsFile, readVerdictsFile } from './store.ts';
export type { ReviewFileError } from './store.ts';

// Holds the lock of the record until the scope closes.
const holdRecordLock = (folder: string, report: string) =>
  holdLock(
    folder,
    nameRecordLock(report),
    (holder) =>
      new ReviewLockError({
        message: `process ${String(holder)} holds the lock of the review record of ${quote(report)}`,
      }),
  );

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

// The record of the same base that a whole-range round takes its earlier findings from: one that no
// other record continues, and of those the one nearest to the head of the round.
const findEarlierRound = Effect.fn('findEarlierRound')(function* (
  records: readonly ReviewRecord[],
  { base, head }: CommitRange,
): Effect.fn.Return<string | null, GitCommandError, Git> {
  const continued = new Set(records.map(({ previous }) => previous));
  const ofBase = records.filter((record) => record.base === base && record.clean);
  const unnamed = ofBase.filter(({ report }) => !continued.has(report));
  const earlier = yield* Effect.filter(unnamed, (record) => isAncestor(record.head, head));

  const nearest = yield* Effect.filter(earlier, (record) =>
    Effect.forEach(earlier, (other) => isAncestor(other.head, record.head)).pipe(
      Effect.map((answers) => answers.every(Boolean)),
    ),
  );

  return choosePreferred(nearest)?.report ?? null;
});

// Another round than a whole-range one continues a round of its own base, and only one walkable
// record may end at its `from`.
const findPrevious = Effect.fn('findPrevious')(function* (
  folder: string,
  range: CommitRange,
): Effect.fn.Return<
  string | null,
  ReviewRefusedError | ReviewFileError | GitCommandError | PlatformError.PlatformError,
  Git | FileSystem.FileSystem
> {
  const records = yield* readAllRecords(folder);

  if (readsWholeRange(range)) {
    return yield* findEarlierRound(records, range);
  }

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

const lineSuffix = /:\d+$/u;

// A file that the range added did not exist before the change, so no finding in it did either.
const checkOrigins = Effect.fn('checkOrigins')(function* (
  findings: readonly Finding[],
  { base, head }: CommitRange,
): Effect.fn.Return<void, ReviewRefusedError | GitCommandError, Git> {
  const existing = findings.filter(
    (finding) => finding.status === 'confirmed' && finding.origin === 'existing',
  );

  if (existing.length === 0) {
    return;
  }

  const git = yield* Git;

  const output = yield* git.run([
    'diff',
    '--name-only',
    '--diff-filter=A',
    '--find-renames',
    '--no-relative',
    '-z',
    base,
    head,
  ]);

  const added = new Set(output.split('\0'));

  const refusals = existing
    .filter(({ place }) => added.has(place) || added.has(place.replace(lineSuffix, '')))
    .map(({ id, place }): ReviewRefusal => {
      const message = `finding ${quote(id)} has the origin existing, but the range added ${quote(place)}`;

      return { tag: 'existing-in-added-file', message };
    });

  yield* refuseAny(refusals);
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

    const previous = yield* findPrevious(folder, range);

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

// The findings of a chain with a gap or a loop are unknown, so a verdict on any of them is refused.
const listChainFindings = Effect.fn('listChainFindings')(function* (
  folder: string,
  record: ReviewRecord,
): Effect.fn.Return<
  Set<string>,
  ReviewRefusedError | ReviewFileError | PlatformError.PlatformError,
  FileSystem.FileSystem
> {
  const chain = yield* walkChain(folder, record);

  if (chain.end === 'gap') {
    return yield* refuse({
      tag: 'broken-chain',
      message:
        `the chain of ${quote(record.report)} needs the record of ${quote(chain.previous)}, which does not ` +
        'exist or ends at another commit than the round after it reads from; record a whole-range ' +
        'round',
    });
  }

  if (chain.end === 'loop') {
    return yield* refuse({
      tag: 'broken-chain',
      message: `the chain of ${quote(record.report)} returns to ${quote(chain.previous)}; record a whole-range round`,
    });
  }

  return new Set(chain.records.flatMap(listFindingIds));
});

// A fix lands after the round that found it, so its commit is in the range from the base to
// `head`, the checkout, not to the head of the round.
const checkVerdict = Effect.fn('checkVerdict')(function* (
  id: string,
  verdict: RequestedVerdicts[string],
  { base, head }: { base: string; head: string | undefined },
): Effect.fn.Return<CheckedVerdict, GitCommandError, Git> {
  if (verdict.verdict !== 'fixed') {
    return { recorded: verdict };
  }

  const commit = yield* resolveCommit(verdict.commit);

  if (commit === undefined) {
    const message = `the fixed commit ${quote(verdict.commit)} of finding ${quote(id)} names no commit`;

    return { refusal: { tag: 'unknown-commit', message } };
  }

  const isOnBranch = head !== undefined && (yield* isAncestor(commit, head));
  const isInRange = isOnBranch && !(yield* isAncestor(commit, base));

  if (!isInRange) {
    const message = `the fixed commit ${commit} of finding ${quote(id)} is not in ${base}..HEAD`;

    return { refusal: { tag: 'fixed-outside-range', message } };
  }

  return { recorded: { verdict: 'fixed', commit } };
});

const checkVerdicts = Effect.fn('checkVerdicts')(function* (
  folder: string,
  record: ReviewRecord,
  verdicts: RequestedVerdicts,
): Effect.fn.Return<
  Record<string, RecordedVerdict>,
  ReviewRefusedError | ReviewFileError | GitCommandError | PlatformError.PlatformError,
  Git | FileSystem.FileSystem
> {
  const known = yield* listChainFindings(folder, record);

  // One read of the checkout ends the range of every verdict, so a checkout during the call cannot
  // end two verdicts' ranges at different commits.
  const head = yield* resolveCommit('HEAD');
  const refusals: ReviewRefusal[] = [];
  const recorded: [string, RecordedVerdict][] = [];

  for (const [id, verdict] of Object.entries(verdicts)) {
    if (!known.has(id)) {
      const message = `finding ${quote(id)} is in no record of the chain of ${quote(record.report)}`;

      refusals.push({ tag: 'unknown-finding', message });
    }

    const checked = yield* checkVerdict(id, verdict, { base: record.base, head });

    if ('refusal' in checked) {
      refusals.push(checked.refusal);
    } else {
      recorded.push([id, checked.recorded]);
    }
  }

  yield* refuseAny(refusals);

  // Assigning the finding ID `__proto__` would set the prototype, and an entry makes it a key.
  return Object.fromEntries(recorded);
});

// A later verdict of a finding replaces its earlier one.
export const recordVerdicts: (
  request: VerdictsRequest,
) => Effect.Effect<ReviewRecord, ReviewError, ReviewServices> = Effect.fn('recordVerdicts')(
  function* (request: VerdictsRequest) {
    const folder = yield* reviewFolder;
    const report = yield* findReportName(folder, request.report);

    yield* holdRecordLock(folder, report);

    const record = yield* readRecord(folder, report);

    if (record === undefined) {
      return yield* refuse({
        tag: 'no-record',
        message: `the report ${quote(report)} has no review record; run fyr review record first`,
      });
    }

    const verdicts = yield* checkVerdicts(folder, record, request.verdicts);
    const updated = { ...record, verdicts: { ...record.verdicts, ...verdicts } };

    yield* writeRecord(folder, updated);

    return updated;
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
