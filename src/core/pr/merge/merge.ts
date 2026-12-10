import { Effect } from 'effect';
import type { FileSystem } from 'effect';

import { catchStatusOne, Git } from '../../git.ts';
import type { GitCommandError, RunGit } from '../../git.ts';
import { checkGrant } from '../../grant/grant.ts';
import { findMergeRefusal } from '../../review/review.ts';
import type { MergeRefusal } from '../../review/review.ts';
import {
  mergeAtHead,
  readAllowedMergeMethods,
  readCurrentRepository,
  readMergeBase,
  readMergeState,
  readPullRequest,
  readPullRequestDetails,
} from '../gh/gh.ts';
import type { Gh, MergeMethod, MergeState, PullRequestDetails } from '../gh/gh.ts';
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

// `configured` picks among several allowed methods only.
const chooseMergeMethod = Effect.fn('chooseMergeMethod')(function* (
  repository: string,
): Effect.fn.Return<
  { method: MergeMethod } | Refused,
  Effect.Error<typeof readAllowedMergeMethods> | GitCommandError,
  Gh | Git
> {
  const allowed = yield* readAllowedMergeMethods;
  const [only, another] = allowed;

  if (only === undefined) {
    return refuse('merge-method', `${repository} allows no merge method`);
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
        `${repository} allows ${allowed.join(', ')}; name one of them with ` +
          '`git config fyr.merge.method`',
      )
    : { method };
});

const headChangedPattern = /Head branch was modified/u;

const unknownOutcome = (message: string): MergeResult => ({ outcome: 'unknown', message });

// What GitHub holds after the merge call. `failure` is the message of a call that failed, which a
// merge that landed anyway outweighs.
const judgeMerge = (state: MergeState, head: string, failure: string | undefined): MergeResult => {
  if (state.state !== 'merged') {
    const unmerged = `the pull request is ${state.state} and in no merge queue`;

    return state.isQueued ? { outcome: 'merge-queued' } : unknownOutcome(failure ?? unmerged);
  }

  if (state.head !== head) {
    return unknownOutcome(`the pull request is merged at ${state.head}, not at ${head}`);
  }

  return state.mergeCommit === undefined
    ? unknownOutcome('GitHub names no merge commit')
    : { outcome: 'merged', commit: state.mergeCommit };
};

const callAndReadBack = Effect.fn('callAndReadBack')(function* (
  number: number,
  head: string,
  method: MergeMethod,
) {
  const failure = yield* mergeAtHead(number, head, method).pipe(
    Effect.as(undefined),
    Effect.catch((error) => Effect.succeed(error.message)),
  );

  if (headChangedPattern.test(failure ?? '')) {
    return { outcome: 'head-changed' } as const;
  }

  const state = yield* readMergeState(number);

  return judgeMerge(state, head, failure);
});

// Once the merge call is sent, no failure or bug can say that nothing was merged.
const sendMerge = (
  number: number,
  head: string,
  method: MergeMethod,
): Effect.Effect<MergeResult, never, Gh> =>
  callAndReadBack(number, head, method).pipe(
    Effect.catch((error) => Effect.succeed(unknownOutcome(error.message))),
    Effect.catchDefect((defect) => {
      const message = defect instanceof Error ? defect.message : String(defect);

      return Effect.succeed(unknownOutcome(message));
    }),
  );

// Merges the pull request only when every check passes, in this order: it is ready, a full-send
// grant covers it, it is not stacked, its body lists nothing unverified, one merge method applies,
// and the review records cover its head.
export const mergePullRequest = Effect.fn('mergePullRequest')(function* (
  { number, token }: MergeRequest,
  runGit: RunGit,
) {
  const facts = yield* readPullRequest(number);

  if (!describeStatus(facts).isReady) {
    const blockers = listBlockers(facts).join('; ');

    return refuse('not-ready', `fyr pr status does not call ${facts.head} ready: ${blockers}`);
  }

  const details = yield* readPullRequestDetails(number);
  const { nameWithOwner, defaultBranch } = yield* readCurrentRepository;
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

  const chosen = yield* chooseMergeMethod(nameWithOwner);

  if ('outcome' in chosen) {
    return chosen;
  }

  const base = facts.baseHead ?? details.baseRefName;
  const mergeBase = yield* readMergeBase(details.repository, base, facts.head);
  const recordRefusal = yield* findMergeRefusal({ base: mergeBase, head: facts.head }, runGit);

  if (recordRefusal !== undefined) {
    return refuse(recordRefusal.tag, recordRefusal.message);
  }

  return yield* sendMerge(number, facts.head, chosen.method);
});
