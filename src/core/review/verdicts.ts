import { Effect } from 'effect';
import type { FileSystem, PlatformError } from 'effect';

import { ignoreReplacements, isAncestor, resolveCommit } from '../git.ts';
import type { Git, GitCommandError } from '../git.ts';
import { listFindingIds } from './record.ts';
import type { RecordedVerdict, RequestedVerdicts, ReviewRecord } from './record.ts';
import { quote, refuse, refuseAny } from './refusal.ts';
import type { ReviewRefusal, ReviewRefusedError } from './refusal.ts';
import { findReportName } from './report.ts';
import { holdRecordLock, readRecord, reviewFolder, walkChain, writeRecord } from './store.ts';
import type { ReviewError, ReviewFileError, ReviewServices } from './store.ts';

interface VerdictsRequest {
  report: string;
  verdicts: RequestedVerdicts;
}

type CheckedVerdict = { recorded: RecordedVerdict } | { refusal: ReviewRefusal };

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
