import { Effect } from 'effect';
import type { FileSystem } from 'effect';

import { catchStatusOne, Git } from '../../git.ts';
import type { GitCommandError } from '../../git.ts';
import { checkGrant } from '../../grant/grant.ts';
import type { StoreError } from '../../grant/grant.ts';
import { findMergeRefusal } from '../../review/review.ts';
import type { MergeRefusal, ReviewFileError } from '../../review/review.ts';
import {
  disableAutoMerge,
  mergeAtHead,
  readAllowedMergeMethods,
  readCurrentRepository,
  readMergeBase,
  readMergeState,
  readPullRequest,
  readPullRequestDetails,
} from '../gh/gh.ts';
import type {
  Gh,
  GhCommandError,
  GhResponseError,
  MergeMethod,
  MergeState,
  PullRequestDetails,
  Repository,
} from '../gh/gh.ts';
import { describeStatus, listBlockers } from '../status.ts';
import { listsUnverified } from './notVerified.ts';

export interface MergeRequest {
  number: number;
  token: string;
}

interface Refused {
  outcome: 'refused';
  tag: 'not-ready' | 'no-grant' | 'stacked' | 'not-verified' | 'merge-method' | MergeRefusal['tag'];
  message: string;
}

export type MergeResult =
  | Refused
  | { outcome: 'merged'; commit: string }
  | { outcome: 'merge-queued' }
  | { outcome: 'head-changed' }
  | { outcome: 'unknown'; message: string };

export type MergeServices = Gh | Git | FileSystem.FileSystem;

export type MergeError = GhCommandError | GhResponseError | ReviewFileError | StoreError;

// The merge and every read about it name this repository, since gh's default can change between two
// calls.
interface Target {
  repository: Repository;
  number: number;
  head: string;
}

interface CurrentRepository {
  nameWithOwner: string;
  defaultBranch: string | undefined;
}

const refuse = (tag: Refused['tag'], message: string): Refused => ({
  outcome: 'refused',
  tag,
  message,
});

// A grant covers a branch of its repository, and a fork can have a branch of the same name.
const findGrantRefusal = Effect.fn('findGrantRefusal')(function* (
  details: PullRequestDetails,
  repository: string,
  token: string,
) {
  if (details.isCrossRepository) {
    const url = details.headRepositoryUrl;
    const fork = url === undefined ? 'a deleted fork' : `the fork ${url}`;

    return refuse(
      'no-grant',
      `the head of the pull request is in ${fork}, and a grant covers a branch of ${repository}`,
    );
  }

  const request = { kind: 'full-send', branch: details.headRefName, repository, token } as const;

  return yield* checkGrant(request).pipe(
    Effect.as(undefined),
    Effect.catchTag('GrantCheckError', (error) =>
      Effect.succeed(refuse('no-grant', error.message)),
    ),
  );
});

// Neither part of `owner/name` holds a `/`.
const splitRepository = (nameWithOwner: string): Repository => {
  const separator = nameWithOwner.indexOf('/');
  const owner = nameWithOwner.slice(0, separator);
  const name = nameWithOwner.slice(separator + 1);

  return { owner, name };
};

// `configured` picks among several allowed methods only.
const chooseMergeMethod = Effect.fn('chooseMergeMethod')(function* (
  nameWithOwner: string,
): Effect.fn.Return<
  { method: MergeMethod } | Refused,
  Effect.Error<ReturnType<typeof readAllowedMergeMethods>> | GitCommandError,
  Gh | Git
> {
  const repository = splitRepository(nameWithOwner);
  const allowed = yield* readAllowedMergeMethods(repository);
  const [only, another] = allowed;

  if (only === undefined) {
    return refuse('merge-method', `${nameWithOwner} allows no merge method`);
  }

  if (another === undefined) {
    return { method: only };
  }

  const git = yield* Git;
  const configured = yield* catchStatusOne(git.run(['config', '--get', 'fyr.merge.method']));
  const method = allowed.find((candidate) => candidate === configured?.trimEnd());

  return method === undefined
    ? refuse(
        'merge-method',
        `${nameWithOwner} allows ${allowed.join(', ')}; name one of them with ` +
          '`git config fyr.merge.method`',
      )
    : { method };
});

const headChangedPattern = /Head branch was modified/u;

const unknownOutcome = (message: string): MergeResult => ({ outcome: 'unknown', message });

// A pull request in the queue has not merged yet. The queue must hold the head that was sent.
const judgeUnmerged = (
  state: MergeState,
  head: string,
  failure: string | undefined,
): MergeResult => {
  if (!state.isQueued) {
    const unmerged = `the pull request is ${state.state} and in no merge queue`;

    return unknownOutcome(failure ?? unmerged);
  }

  return state.head === head
    ? { outcome: 'merge-queued' }
    : unknownOutcome(`the pull request is queued at ${state.head}, not at ${head}`);
};

// What GitHub holds after the merge call. `failure` is the message of a call that failed, which a
// merge that landed anyway outweighs.
const judgeMerge = (state: MergeState, head: string, failure: string | undefined): MergeResult => {
  if (state.state !== 'merged') {
    return judgeUnmerged(state, head, failure);
  }

  if (state.head !== head) {
    return unknownOutcome(`the pull request is merged at ${state.head}, not at ${head}`);
  }

  return state.mergeCommit === undefined
    ? unknownOutcome('GitHub names no merge commit')
    : { outcome: 'merged', commit: state.mergeCommit };
};

const describeDefect = (defect: unknown): string =>
  defect instanceof Error ? defect.message : String(defect);

const describeDisarm = (state: MergeState): string => {
  if (state.isQueued) {
    return 'auto-merge may still be on: the pull request is still in a merge queue';
  }

  return state.isAutoMergeOn
    ? 'auto-merge may still be on: GitHub still shows auto-merge on'
    : 'auto-merge is disabled';
};

// On a branch with a merge queue, the merge call can turn auto-merge on, which would merge later.
// gh can exit 0 and leave it on, so the pull request is read back after the call.
const disarmAutoMerge = (
  { repository, number }: Target,
  reason: string,
): Effect.Effect<MergeResult, never, Gh> =>
  disableAutoMerge(repository, number).pipe(
    Effect.andThen(readMergeState(repository, number)),
    Effect.map(describeDisarm),
    Effect.catch((error) => Effect.succeed(`auto-merge may still be on: ${error.message}`)),
    Effect.catchDefect((defect) =>
      Effect.succeed(`auto-merge may still be on: ${describeDefect(defect)}`),
    ),
    Effect.map((note) => unknownOutcome(`${reason}; ${note}`)),
  );

const callAndReadBack = Effect.fn('callAndReadBack')(function* (
  target: Target,
  method: MergeMethod,
) {
  const { repository, number, head } = target;

  const failure = yield* mergeAtHead(repository, number, head, method).pipe(
    Effect.as(undefined),
    Effect.catch((error) => Effect.succeed(error.message)),
  );

  if (headChangedPattern.test(failure ?? '')) {
    return { outcome: 'head-changed' } as const;
  }

  const state = yield* readMergeState(repository, number);

  const result = judgeMerge(state, head, failure);

  if (state.state === 'merged' || result.outcome !== 'unknown') {
    return result;
  }

  return yield* disarmAutoMerge(target, result.message);
});

// Once the merge call is sent, no failure or bug can say that nothing was merged.
const sendMerge = (target: Target, method: MergeMethod): Effect.Effect<MergeResult, never, Gh> =>
  callAndReadBack(target, method).pipe(
    Effect.catch((error) => disarmAutoMerge(target, error.message)),
    Effect.catchDefect((defect) => disarmAutoMerge(target, describeDefect(defect))),
  );

// The checks of the pull request itself: it is ready, a full-send grant covers it, it is not
// stacked, and its body lists nothing unverified.
const checkPullRequest = Effect.fn('checkPullRequest')(function* (
  number: number,
  { nameWithOwner, defaultBranch }: CurrentRepository,
  token: string,
) {
  const repository = splitRepository(nameWithOwner);
  const facts = yield* readPullRequest(number, repository);

  if (!describeStatus(facts).isReady) {
    const blockers = listBlockers(facts).join('; ');

    return refuse('not-ready', `fyr pr status does not call ${facts.head} ready: ${blockers}`);
  }

  const details = yield* readPullRequestDetails(number, repository);
  const grantRefusal = yield* findGrantRefusal(details, nameWithOwner, token);

  if (grantRefusal !== undefined) {
    return grantRefusal;
  }

  if (details.baseRefName !== defaultBranch) {
    const base = details.baseRefName;

    return refuse('stacked', `the base ${base} is not the default branch of ${nameWithOwner}`);
  }

  if (listsUnverified(details.body)) {
    return refuse('not-verified', 'the body lists items under "**Not verified:**"');
  }

  return { head: facts.head, baseRefName: details.baseRefName };
});

// Merges the pull request only when every check passes, in this order: it is ready, a full-send
// grant covers it, it is not stacked, its body lists nothing unverified, one merge method applies,
// and the review records cover its head.
export const mergePullRequest = Effect.fn('mergePullRequest')(function* ({
  number,
  token,
}: MergeRequest): Effect.fn.Return<MergeResult, MergeError, MergeServices> {
  // gh's default repository can change between two calls, so every later call names this one.
  const current = yield* readCurrentRepository;
  const repository = splitRepository(current.nameWithOwner);
  const checked = yield* checkPullRequest(number, current, token);

  if ('outcome' in checked) {
    return checked;
  }

  const chosen = yield* chooseMergeMethod(current.nameWithOwner);

  if ('outcome' in chosen) {
    return chosen;
  }

  const mergeBase = yield* readMergeBase(repository, checked.baseRefName, checked.head);
  const recordRefusal = yield* findMergeRefusal({ base: mergeBase, head: checked.head });

  if (recordRefusal !== undefined) {
    return refuse(recordRefusal.tag, recordRefusal.message);
  }

  // The pull request and the grant can change while the checks above read, so they are checked
  // again right before the write.
  const late = yield* checkPullRequest(number, current, token);

  if ('outcome' in late) {
    return late;
  }

  if (late.head !== checked.head) {
    return { outcome: 'head-changed' } as const;
  }

  const target = { repository, number, head: checked.head };

  return yield* sendMerge(target, chosen.method);
});
