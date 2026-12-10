import { Effect } from 'effect';
import type { FileSystem, PlatformError } from 'effect';

import { Git, isAncestor, resolveCommit } from '../git.ts';
import type { GitCommandError } from '../git.ts';
import { isNotFound } from '../platformError.ts';
import { compareRebase } from '../pr/restack.ts';
import { choosePreferred, choosePrevious, isWalkable } from './record.ts';
import type { ReviewRecord } from './record.ts';
import { quote } from './refusal.ts';
import { readAllRecords, reviewFolder, walkChain } from './store.ts';
import type { Chain, ReviewFileError } from './store.ts';

export interface MergeRange {
  base: string;
  head: string;
}

export interface MergeRefusal {
  tag: 'unreviewed-head' | 'untriaged-finding' | 'blocked-finding';
  message: string;
}

// A record whose chain the merge rests on. `base` is the base that the first round of the chain
// must start at, and `replayed` names each reviewed commit by the commit that replays it.
interface Covering {
  record: ReviewRecord;
  base: string;
  replayed: ReadonlyMap<string, string>;
}

const refuseHead = (message: string): MergeRefusal => ({ tag: 'unreviewed-head', message });

// A push sends the objects themselves, so a commit counts only without its replacement.
const ignoreReplacements = Effect.updateService(Git, (git) => ({
  run: (gitArguments, environment) =>
    git.run(['--no-replace-objects', ...gitArguments], environment),
}));

const findMissingCommit = Effect.fn('findMissingCommit')(function* (
  commits: readonly string[],
): Effect.fn.Return<string | undefined, GitCommandError, Git> {
  for (const commit of commits) {
    if ((yield* resolveCommit(commit).pipe(ignoreReplacements)) === undefined) {
      return commit;
    }
  }

  return undefined;
});

// The clone has no review folder until its first review.
const readRecords = (folder: string) =>
  readAllRecords(folder).pipe(
    Effect.catchTag('PlatformError', (error) =>
      isNotFound(error) ? Effect.succeed([]) : Effect.fail(error),
    ),
  );

// A round of other commits covers the merged range when a rebase only moved those commits.
const carryRecord = Effect.fn('carryRecord')(function* (
  record: ReviewRecord,
  range: MergeRange,
): Effect.fn.Return<Covering | undefined, GitCommandError, Git> {
  if ((yield* findMissingCommit([record.base, record.head])) !== undefined) {
    return undefined;
  }

  const comparison = yield* compareRebase({
    oldBase: record.base,
    oldHead: record.head,
    newBase: range.base,
    newHead: range.head,
  });

  if (!comparison.isBaseOnly) {
    return undefined;
  }

  const replayed = new Map(
    comparison.commits.flatMap((match) =>
      match.kind === 'same' ? [[match.oldCommit, match.newCommit] as const] : [],
    ),
  );

  return { record, base: record.base, replayed };
});

// A walkable round of the merged range stands alone. Otherwise every record that a rebase carries
// over counts, since each reviewed the same commits.
const listCoverings = Effect.fn('listCoverings')(function* (
  records: readonly ReviewRecord[],
  range: MergeRange,
): Effect.fn.Return<Covering[], GitCommandError, Git> {
  const merged = { base: range.base, from: range.head };
  const atHead = choosePrevious(records, merged);

  if (atHead !== undefined && isWalkable(atHead)) {
    return [{ record: atHead, base: range.base, replayed: new Map() }];
  }

  const carried: Covering[] = [];

  for (const record of records.filter(isWalkable)) {
    const covering = yield* carryRecord(record, range);

    if (covering !== undefined) {
      carried.push(covering);
    }
  }

  return carried;
});

// The chain must cover every commit from `base` to its head, each in a clean, complete round.
const findChainProblem = ({ records, end }: Chain, base: string): string | undefined => {
  const [newest] = records;
  const first = records.at(-1) ?? newest;
  const unusable = records.find((record) => !isWalkable(record));

  if (end !== 'root') {
    return `the chain of ${quote(newest.report)} does not reach a first round`;
  }

  if (unusable !== undefined) {
    return `the round ${quote(unusable.report)} is incomplete or not clean`;
  }

  if (first.from !== first.base) {
    return `the first round ${quote(first.report)} does not read from its base`;
  }

  if (first.base !== base) {
    return `the first round ${quote(first.report)} starts at ${first.base}, not at ${base}`;
  }

  return undefined;
};

// The record nearest the head holds the latest verdict of a finding.
const findVerdict = (records: readonly ReviewRecord[], id: string) =>
  records.find((record) => Object.hasOwn(record.verdicts, id))?.verdicts[id];

const isHeldByHead = Effect.fn('isHeldByHead')(function* (
  commit: string,
  head: string,
): Effect.fn.Return<boolean, GitCommandError, Git> {
  const isLocal = (yield* resolveCommit(commit).pipe(ignoreReplacements)) !== undefined;

  return isLocal && (yield* isAncestor(commit, head).pipe(ignoreReplacements));
});

const findFindingRefusal = Effect.fn('findFindingRefusal')(function* (
  records: readonly ReviewRecord[],
  head: string,
  replayed: Covering['replayed'],
): Effect.fn.Return<MergeRefusal | undefined, GitCommandError, Git> {
  const ids = [...new Set(records.flatMap((record) => record.findings))];
  const blocked: string[] = [];

  for (const id of ids) {
    const verdict = findVerdict(records, id);

    if (verdict === undefined) {
      return { tag: 'untriaged-finding', message: `finding ${quote(id)} has no triage verdict` };
    }

    if (verdict.verdict === 'blocked') {
      blocked.push(id);
    }

    if (verdict.verdict !== 'fixed') {
      continue;
    }

    const commit = replayed.get(verdict.commit) ?? verdict.commit;

    if (!(yield* isHeldByHead(commit, head))) {
      const message = `finding ${quote(id)} was fixed in ${commit}, which ${head} does not hold`;

      return { tag: 'untriaged-finding', message };
    }
  }

  const [firstBlocked] = blocked;

  return firstBlocked === undefined
    ? undefined
    : { tag: 'blocked-finding', message: `finding ${quote(firstBlocked)} is blocked` };
});

const findCoveringRefusal = Effect.fn('findCoveringRefusal')(function* (
  folder: string,
  covering: Covering,
  head: string,
) {
  const chain = yield* walkChain(folder, covering.record);
  const problem = findChainProblem(chain, covering.base);

  return problem === undefined
    ? yield* findFindingRefusal(chain.records, head, covering.replayed)
    : refuseHead(problem);
});

// Each covering must pass. The refusal is the one of the preferred record among those that fail.
const findPreferredRefusal = Effect.fn('findPreferredRefusal')(function* (
  folder: string,
  coverings: readonly Covering[],
  head: string,
) {
  const refusals = new Map<ReviewRecord, MergeRefusal>();

  for (const covering of coverings) {
    const refusal = yield* findCoveringRefusal(folder, covering, head);

    if (refusal !== undefined) {
      refusals.set(covering.record, refusal);
    }
  }

  const refused = [...refusals.keys()];
  const preferred = choosePreferred(refused);

  return preferred === undefined ? undefined : refusals.get(preferred);
});

// Says why the review records do not allow the merge of `range.head` onto `range.base`, the merge
// base of the pull request.
export const findMergeRefusal = Effect.fn('findMergeRefusal')(function* (
  range: MergeRange,
): Effect.fn.Return<
  MergeRefusal | undefined,
  GitCommandError | ReviewFileError | PlatformError.PlatformError,
  Git | FileSystem.FileSystem
> {
  const missing = yield* findMissingCommit([range.base, range.head]);

  if (missing !== undefined) {
    return refuseHead(`the commit ${missing} is not in the local repository`);
  }

  const folder = yield* reviewFolder;
  const records = yield* readRecords(folder);
  const coverings = yield* listCoverings(records, range);

  if (coverings.length === 0) {
    return refuseHead(`no clean, complete review record covers ${range.base}..${range.head}`);
  }

  return yield* findPreferredRefusal(folder, coverings, range.head);
});
