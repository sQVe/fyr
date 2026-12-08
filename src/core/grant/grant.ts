import { Clock, Effect, Order, Ref, Schema } from 'effect';
import type { FileSystem, PlatformError } from 'effect';
import { SecureRandom } from 'effect/crypto';

import { Git } from '../git.ts';
import type { GitCommandError } from '../git.ts';
import { takeLock } from '../lock.ts';
import type { LockFiles, LockResult } from '../lock.ts';
import { readCurrentRepository } from '../pr/gh/gh.ts';
import type { Gh, GhCommandError, GhResponseError } from '../pr/gh/gh.ts';
import {
  describeAbsentGrant,
  describeExpiry,
  describeWrongToken,
  describePlannedGrant,
  digestPlannedGrant,
  findGrantProblem,
  findStartRefusals,
  grantProblemReasons,
  isExpired,
} from './record.ts';
import type { Grant, GrantRequest, PlannedGrant, StartRefusal } from './record.ts';
import {
  grantFolder,
  makeGrantFolder,
  nameGrantFile,
  readAllGrants,
  readCeiling,
  readGrant,
  readGrantToEnd,
  removeGrant,
  writeGrant,
} from './store.ts';
import type { GrantConfigError, GrantFileError } from './store.ts';

export type StartInput = Omit<PlannedGrant, 'repository'>;

export interface StartPreview {
  text: string;
  digest: string;
  refusals: StartRefusal[];
}

export type StartResult =
  | { outcome: 'refused'; refusals: readonly [StartRefusal, ...StartRefusal[]] }
  | { outcome: 'started'; grant: Grant; expiresAt: string };

interface EndRefusal {
  tag: 'no-grant' | 'wrong-token';
  message: string;
}

export type EndResult = { outcome: 'ended' } | { outcome: 'refused'; refusal: EndRefusal };

// The lock is released after the step is done, so a failed release leaves the step's outcome as it
// is. The lock then names a process that has ended, and the next run removes it.
export interface Locked<Value> {
  value: Value;
  releaseProblem: string | undefined;
}

export type StoreError = GitCommandError | GrantFileError | PlatformError.PlatformError;

export type ReadError = StoreError | GhCommandError | GhResponseError | GrantConfigError;

export { GrantConfigError, GrantFileError } from './store.ts';
export type { Grant, GrantKind, StartRefusal } from './record.ts';
export { describeExpiry, isGrantKind, isGrantSource } from './record.ts';

export class GrantDigestError extends Schema.TaggedError<
  GrantDigestError,
  { readonly brand: unique symbol }
>()('GrantDigestError', { message: Schema.String }) {}

export class GrantBranchError extends Schema.TaggedError<
  GrantBranchError,
  { readonly brand: unique symbol }
>()('GrantBranchError', { message: Schema.String }) {}

export class GrantLockError extends Schema.TaggedError<
  GrantLockError,
  { readonly brand: unique symbol }
>()('GrantLockError', { message: Schema.String }) {}

export class GrantCheckError extends Schema.TaggedError<
  GrantCheckError,
  { readonly brand: unique symbol }
>()('GrantCheckError', {
  reason: Schema.Literals(grantProblemReasons),
  message: Schema.String,
}) {}

const tokenBytes = 16;

const readActiveGrant = Effect.fn('readActiveGrant')(function* (
  folder: string,
  branch: string,
): Effect.fn.Return<Grant | undefined, StoreError, FileSystem.FileSystem> {
  const grant = yield* readGrant(folder, branch);
  const now = yield* Clock.currentTimeMillis;

  return grant === undefined || isExpired(grant, now) ? undefined : grant;
});

const takeBranchLock = (folder: string, branch: string, lockFiles: LockFiles) =>
  Effect.suspend(() => {
    const lock = takeLock(folder, nameGrantFile(branch), lockFiles);

    if (lock.outcome === 'held') {
      const message = `process ${lock.pid} holds the lock of the grant of ${branch}`;

      return Effect.fail(new GrantLockError({ message }));
    }

    return Effect.succeed(lock);
  });

const releaseBranchLock = (
  lock: Extract<LockResult, { outcome: 'taken' }>,
  branch: string,
): string | undefined => {
  try {
    lock.release();

    return undefined;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    return `the lock of the grant of ${branch} stays until this process ends: ${message}`;
  }
};

// Each run that writes takes the lock of its branch, so two runs never both find the branch free.
// The folder is made first, because the lock module would make it with the default mode.
const withBranchLock = <Value, Failure, Services>(
  folder: string,
  branch: string,
  lockFiles: LockFiles,
  effect: Effect.Effect<Value, Failure, Services>,
): Effect.Effect<
  Locked<Value>,
  Failure | GrantLockError | PlatformError.PlatformError,
  Services | FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const releaseProblem = yield* Ref.make<string | undefined>(undefined);

    yield* makeGrantFolder(folder);

    const value = yield* Effect.acquireUseRelease(
      takeBranchLock(folder, branch, lockFiles),
      () => effect,
      (lock) => Effect.suspend(() => Ref.set(releaseProblem, releaseBranchLock(lock, branch))),
    );

    return { value, releaseProblem: yield* Ref.get(releaseProblem) };
  });

const refusedNameExitStatus = 128;

// git prints the name it checked, and expands a name such as `@{-1}` to another branch, so only a
// name that comes back as given is the branch the grant names.
const checkBranchName = Effect.fn('checkBranchName')(function* (
  branch: string,
): Effect.fn.Return<string, GitCommandError | GrantBranchError, Git> {
  const git = yield* Git;

  const output = yield* git.run(['check-ref-format', '--branch', branch]).pipe(
    Effect.catchIf(
      (error) => error.exitStatus === refusedNameExitStatus,
      () => Effect.undefined,
    ),
  );

  if (output !== `${branch}\n`) {
    return yield* new GrantBranchError({ message: `'${branch}' is not a valid branch name` });
  }

  return branch;
});

const planGrant = Effect.fn('planGrant')(function* (
  input: StartInput,
): Effect.fn.Return<
  { planned: PlannedGrant; defaultBranch: string | undefined },
  GhCommandError | GhResponseError,
  Gh
> {
  const current = yield* readCurrentRepository;
  const planned = { ...input, repository: current.nameWithOwner };

  return { planned, defaultBranch: current.defaultBranch };
});

const findRefusals = Effect.fn('findRefusals')(function* (
  folder: string,
  planned: PlannedGrant,
  defaultBranch: string | undefined,
): Effect.fn.Return<StartRefusal[], StoreError | GrantConfigError, Git | FileSystem.FileSystem> {
  const ceiling = yield* readCeiling();
  const activeGrant = yield* readActiveGrant(folder, planned.branch);

  return findStartRefusals({ planned, defaultBranch, ceiling, activeGrant });
});

// Reads what `startGrant` reads and writes nothing, so it takes no lock.
export const previewGrantStart = Effect.fn('previewGrantStart')(function* (
  input: StartInput,
): Effect.fn.Return<StartPreview, ReadError | GrantBranchError, Gh | Git | FileSystem.FileSystem> {
  yield* checkBranchName(input.branch);

  const { planned, defaultBranch } = yield* planGrant(input);
  const folder = yield* grantFolder;
  const refusals = yield* findRefusals(folder, planned, defaultBranch);

  return { text: describePlannedGrant(planned), digest: digestPlannedGrant(planned), refusals };
});

const writeNewGrant = Effect.fn('writeNewGrant')(function* (
  folder: string,
  planned: PlannedGrant,
): Effect.fn.Return<
  StartResult,
  PlatformError.PlatformError,
  FileSystem.FileSystem | SecureRandom.SecureRandom
> {
  const random = yield* SecureRandom.SecureRandom;
  const bytes = yield* random.randomBytes(tokenBytes);
  const now = yield* Clock.currentTimeMillis;
  const token = Buffer.from(bytes).toString('hex');
  const grant = { ...planned, startedAt: new Date(now).toISOString(), token };

  yield* writeGrant(folder, grant);

  return { outcome: 'started', grant, expiresAt: describeExpiry(grant) };
});

// Writes the grant whose planned record has `digest`, which is the one a dry run printed.
export const startGrant = Effect.fn('startGrant')(function* (
  input: StartInput,
  digest: string,
  lockFiles: LockFiles,
): Effect.fn.Return<
  Locked<StartResult>,
  ReadError | GrantBranchError | GrantDigestError | GrantLockError,
  Gh | Git | FileSystem.FileSystem | SecureRandom.SecureRandom
> {
  yield* checkBranchName(input.branch);

  const folder = yield* grantFolder;

  // gh is read under the lock, so a default branch that changed since the dry run counts.
  const start = Effect.gen(function* () {
    const { planned, defaultBranch } = yield* planGrant(input);
    const plannedDigest = digestPlannedGrant(planned);

    if (plannedDigest !== digest) {
      return yield* new GrantDigestError({
        message:
          `the planned grant has the digest ${plannedDigest}, and the given digest is ${digest}; ` +
          'run --dry-run again',
      });
    }

    const [firstRefusal, ...otherRefusals] = yield* findRefusals(folder, planned, defaultBranch);

    if (firstRefusal !== undefined) {
      return { outcome: 'refused', refusals: [firstRefusal, ...otherRefusals] } as const;
    }

    return yield* writeNewGrant(folder, planned);
  });

  return yield* withBranchLock(folder, input.branch, lockFiles, start);
});

const byBranch = Order.mapInput(Order.String, (grant: Grant) => grant.branch);

// The active grants of this clone, by branch. With a branch, only its grant.
export const listActiveGrants = Effect.fn('listActiveGrants')(function* (
  branch: string | undefined,
): Effect.fn.Return<Grant[], StoreError, Git | FileSystem.FileSystem> {
  const folder = yield* grantFolder;

  if (branch !== undefined) {
    const grant = yield* readActiveGrant(folder, branch);

    return grant === undefined ? [] : [grant];
  }

  const grants = yield* readAllGrants(folder);
  const now = yield* Clock.currentTimeMillis;

  return grants.filter((grant) => !isExpired(grant, now)).toSorted(byBranch);
});

// Removes the grant of `branch` when `token` is its token, also after it expired or when it starts
// in the future.
export const endGrant = Effect.fn('endGrant')(function* (
  branch: string,
  token: string,
  lockFiles: LockFiles,
): Effect.fn.Return<Locked<EndResult>, StoreError | GrantLockError, Git | FileSystem.FileSystem> {
  const folder = yield* grantFolder;

  const end = Effect.gen(function* () {
    const grant = yield* readGrantToEnd(folder, branch);

    if (grant === undefined) {
      const { message } = describeAbsentGrant(branch);

      return { outcome: 'refused', refusal: { tag: 'no-grant', message } } as const;
    }

    if (grant.token !== token) {
      const { message } = describeWrongToken(branch);

      return { outcome: 'refused', refusal: { tag: 'wrong-token', message } } as const;
    }

    yield* removeGrant(folder, branch);

    return { outcome: 'ended' } as const;
  });

  return yield* withBranchLock(folder, branch, lockFiles, end);
});

// The check a write under a grant runs: an active grant of at least the kind, for the branch and
// the repository, with the token.
export const checkGrant = Effect.fn('checkGrant')(function* (
  request: GrantRequest,
): Effect.fn.Return<Grant, StoreError | GrantCheckError, Git | FileSystem.FileSystem> {
  const folder = yield* grantFolder;
  const grant = yield* readGrant(folder, request.branch);

  if (grant === undefined) {
    return yield* new GrantCheckError(describeAbsentGrant(request.branch));
  }

  const now = yield* Clock.currentTimeMillis;
  const problem = findGrantProblem(grant, request, now);

  if (problem !== undefined) {
    return yield* new GrantCheckError(problem);
  }

  return grant;
});
