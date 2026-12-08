import { createHash } from 'node:crypto';
import { devNull } from 'node:os';
import { join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { it } from '@effect/vitest';
import { Effect, FileSystem, Layer } from 'effect';
import type { Scope } from 'effect';
import { SecureRandom } from 'effect/crypto';
import { TestClock } from 'effect/testing';
import { describe, expect } from 'vitest';

import { withGh } from '../../../tests/ghService.ts';
import { storeFiles } from '../../../tests/storeFiles.ts';
import { Git } from '../git.ts';
import type { Gh } from '../pr/gh/gh.ts';
import {
  checkGrant,
  endGrant,
  GrantCheckError,
  GrantConfigError,
  GrantDigestError,
  GrantFileError,
  GrantLockError,
  listActiveGrants,
  previewGrantStart,
  startGrant,
} from './grant.ts';
import { describePlannedGrant, digestPlannedGrant } from './record.ts';
import type { GrantKind } from './record.ts';

type GrantServices = Git | Gh | FileSystem.FileSystem | SecureRandom.SecureRandom | Scope.Scope;

const startedAt = Date.UTC(2026, 11, 8, 10, 0, 0);
const token = 'ab'.repeat(16);

const request = {
  kind: 'full-stop',
  branch: 'feat/grant',
  task: 'Fix ME-2410',
  words: 'Full stop: fix ME-2410',
  source: 'owner',
} as const;

const planned = { ...request, repository: 'sQVe/fyr' };
const digest = digestPlannedGrant(planned);

const repositoryResponse = JSON.stringify({
  data: { repository: { nameWithOwner: 'sQVe/fyr', defaultBranchRef: { name: 'main' } } },
});

// A hook that runs the tests sets `GIT_` variables for its own repository, and the user's config
// could set a ceiling.
const isolateGit = (folder: string) => ({
  GIT_DIR: join(folder, '.git'),
  GIT_WORK_TREE: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_COMMON_DIR: undefined,
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: '1',
});

const makeRepository = (ceiling: string | undefined) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const folder = yield* fileSystem.makeTempDirectoryScoped({ prefix: 'fyr-grant-' });
    const git = yield* Git;

    yield* git.run(['init', '--quiet'], isolateGit(folder));

    if (ceiling !== undefined) {
      yield* git.run(['config', 'fyr.grant.max', ceiling], isolateGit(folder));
    }

    return folder;
  });

const grantFile = (folder: string, branch: string) => {
  const name = createHash('sha256').update(branch).digest('hex');

  return join(folder, '.git', 'fyr', 'grants', `${name}.json`);
};

// Runs `effect` in a new repository whose ceiling is `ceiling`, at the start time, with a fixed
// token.
const inRepository = <Value, Failure>(
  ceiling: string | undefined,
  effect: (folder: string) => Effect.Effect<Value, Failure, GrantServices>,
) =>
  Effect.gen(function* () {
    const folder = yield* makeRepository(ceiling);

    yield* TestClock.setTime(startedAt);

    return yield* effect(folder).pipe(
      Effect.updateService(Git, (git) => ({
        run: (gitArguments, environment) =>
          git.run(gitArguments, { ...environment, ...isolateGit(folder) }),
      })),
    );
  }).pipe(
    withGh(() => repositoryResponse),
    Effect.provideService(
      SecureRandom.SecureRandom,
      SecureRandom.make((size) => new Uint8Array(size).fill(0xab)),
    ),
    Effect.provide(Layer.merge(Git.layer, NodeFileSystem.layer)),
  );

const readGrantFile = (folder: string, branch: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;

    return JSON.parse(yield* fileSystem.readFileString(grantFile(folder, branch))) as unknown;
  });

describe('previewGrantStart', () => {
  it.effect('prints the planned record with the repository gh uses, and its digest', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        const preview = yield* previewGrantStart(request);

        expect(preview).toEqual({
          text: describePlannedGrant(planned),
          digest,
          refusals: [],
        });
      }),
    ),
  );

  it.effect('refuses every kind when the clone sets no ceiling', () =>
    inRepository(undefined, () =>
      Effect.gen(function* () {
        const preview = yield* previewGrantStart(request);

        expect(preview.refusals.map(({ tag }) => tag)).toEqual(['above-ceiling']);
      }),
    ),
  );

  it.effect('refuses full-send under a full-stop ceiling', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        const preview = yield* previewGrantStart({ ...request, kind: 'full-send' });

        expect(preview.refusals.map(({ tag }) => tag)).toEqual(['above-ceiling']);
      }),
    ),
  );

  it.effect('refuses the default branch that gh names', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        const preview = yield* previewGrantStart({ ...request, branch: 'main' });

        expect(preview.refusals.map(({ tag }) => tag)).toEqual(['default-branch']);
      }),
    ),
  );

  it.effect('fails on a ceiling that names no kind', () =>
    inRepository('yes', () =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(previewGrantStart(request));

        expect(failure).toEqual(
          new GrantConfigError({
            message: "git config fyr.grant.max is 'yes'; it must be full-stop or full-send",
          }),
        );
      }),
    ),
  );
});

describe('startGrant', () => {
  it.effect('writes the record under the branch and returns the token and expiry', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const result = yield* startGrant(request, digest, storeFiles);

        expect(result).toEqual({
          outcome: 'started',
          grant: { ...planned, startedAt: '2026-12-08T10:00:00.000Z', token },
          expiresAt: '2026-12-08T11:30:00.000Z',
        });

        expect(yield* readGrantFile(folder, 'feat/grant')).toEqual({
          ...planned,
          startedAt: '2026-12-08T10:00:00.000Z',
          token,
        });
      }),
    ),
  );

  it.effect('refuses a digest that differs from the planned record and writes nothing', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const otherDigest = digestPlannedGrant({ ...planned, words: 'Full stop: fix ME-2411' });
        const failure = yield* Effect.flip(startGrant(request, otherDigest, storeFiles));
        const fileSystem = yield* FileSystem.FileSystem;

        expect(failure).toEqual(
          new GrantDigestError({
            message:
              `the planned grant has the digest ${digest}, and the given digest is ` +
              `${otherDigest}; run --dry-run again`,
          }),
        );

        expect(yield* fileSystem.exists(grantFile(folder, 'feat/grant'))).toBe(false);
      }),
    ),
  );

  it.effect('refuses a second grant on a branch and keeps the first', () =>
    inRepository('full-send', (folder) =>
      Effect.gen(function* () {
        yield* startGrant(request, digest, storeFiles);
        yield* TestClock.adjust('89 minutes');

        const sendPlanned = { ...planned, kind: 'full-send' } as const;
        const sendRequest = { ...request, kind: 'full-send' } as const;
        const result = yield* startGrant(sendRequest, digestPlannedGrant(sendPlanned), storeFiles);

        expect(result).toEqual({
          outcome: 'refused',
          refusals: [
            {
              tag: 'grant-active',
              message:
                'feat/grant has an active full-stop grant from 2026-12-08T10:00:00.000Z until ' +
                '2026-12-08T11:30:00.000Z',
            },
          ],
        });

        expect(yield* readGrantFile(folder, 'feat/grant')).toMatchObject({ kind: 'full-stop' });
      }),
    ),
  );

  it.effect('replaces a grant that expired', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        yield* startGrant(request, digest, storeFiles);
        yield* TestClock.adjust('90 minutes');

        const result = yield* startGrant(request, digest, storeFiles);

        expect(result).toMatchObject({ outcome: 'started', expiresAt: '2026-12-08T13:00:00.000Z' });

        expect(yield* readGrantFile(folder, 'feat/grant')).toMatchObject({
          startedAt: '2026-12-08T11:30:00.000Z',
        });
      }),
    ),
  );

  it.effect('refuses while another process holds the lock of the branch', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const grants = join(folder, '.git', 'fyr', 'grants');
        const lockName = createHash('sha256').update('feat/grant').digest('hex');

        yield* fileSystem.makeDirectory(grants, { recursive: true });
        yield* fileSystem.writeFileString(join(grants, `${lockName}.lock`), String(process.pid));

        const failure = yield* Effect.flip(startGrant(request, digest, storeFiles));

        expect(failure).toEqual(
          new GrantLockError({
            message: `process ${process.pid} holds the lock of the grant of feat/grant`,
          }),
        );

        expect(yield* fileSystem.exists(grantFile(folder, 'feat/grant'))).toBe(false);
      }),
    ),
  );

  it.effect('fails on a record it cannot read, naming its file', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const file = grantFile(folder, 'feat/grant');

        yield* fileSystem.makeDirectory(join(file, '..'), { recursive: true });
        yield* fileSystem.writeFileString(file, '{"kind": "full-stop"}');

        const failure = yield* Effect.flip(startGrant(request, digest, storeFiles));

        expect(failure).toBeInstanceOf(GrantFileError);
        expect(failure.message).toContain(file);
      }),
    ),
  );
});

const startOn = (branch: string, kind: GrantKind = 'full-stop') => {
  const branchRequest = { ...request, branch, kind };

  return startGrant(
    branchRequest,
    digestPlannedGrant({ ...branchRequest, repository: 'sQVe/fyr' }),
    storeFiles,
  );
};

describe('listActiveGrants', () => {
  it.effect('lists the active grants of the clone by branch, without the expired ones', () =>
    inRepository('full-send', () =>
      Effect.gen(function* () {
        yield* startOn('feat/old');
        yield* TestClock.adjust('30 minutes');
        yield* startOn('feat/b', 'full-send');
        yield* startOn('feat/a');
        yield* TestClock.adjust('60 minutes');

        const grants = yield* listActiveGrants(undefined);

        expect(grants.map(({ branch, kind }) => ({ branch, kind }))).toEqual([
          { branch: 'feat/a', kind: 'full-stop' },
          { branch: 'feat/b', kind: 'full-send' },
        ]);
      }),
    ),
  );

  it.effect('lists only the grant of the given branch', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        yield* startOn('feat/a');
        yield* startOn('feat/b');

        const grants = yield* listActiveGrants('feat/b');

        expect(grants.map(({ branch }) => branch)).toEqual(['feat/b']);
      }),
    ),
  );

  it.effect('lists nothing in a clone that never held a grant', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        expect(yield* listActiveGrants(undefined)).toEqual([]);
        expect(yield* listActiveGrants('feat/a')).toEqual([]);
      }),
    ),
  );
});

describe('endGrant', () => {
  it.effect('removes the grant with its token', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;

        yield* startGrant(request, digest, storeFiles);

        expect(yield* endGrant('feat/grant', token, storeFiles)).toBe('ended');
        expect(yield* fileSystem.exists(grantFile(folder, 'feat/grant'))).toBe(false);
      }),
    ),
  );

  it.effect('removes an expired grant with its token', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        yield* startGrant(request, digest, storeFiles);
        yield* TestClock.adjust('2 hours');

        expect(yield* endGrant('feat/grant', token, storeFiles)).toBe('ended');
      }),
    ),
  );

  it.effect('refuses a wrong token and keeps the grant', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;

        yield* startGrant(request, digest, storeFiles);

        expect(yield* endGrant('feat/grant', 'cd'.repeat(16), storeFiles)).toBe('wrong-token');
        expect(yield* fileSystem.exists(grantFile(folder, 'feat/grant'))).toBe(true);
      }),
    ),
  );

  it.effect('says when the branch has no grant', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        expect(yield* endGrant('feat/grant', token, storeFiles)).toBe('absent');
      }),
    ),
  );
});

describe('checkGrant', () => {
  const check = { kind: 'full-stop', branch: 'feat/grant', repository: 'sQVe/fyr', token } as const;

  it.effect('returns the active grant that covers the kind, branch, repository and token', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        yield* startGrant(request, digest, storeFiles);

        expect(yield* checkGrant(check)).toMatchObject({ branch: 'feat/grant', token });
      }),
    ),
  );

  it.effect('fails with the reason when the grant does not cover the write', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        yield* startGrant(request, digest, storeFiles);

        const failure = yield* Effect.flip(checkGrant({ ...check, kind: 'full-send' }));

        expect(failure).toEqual(
          new GrantCheckError({
            reason: 'lower-kind',
            message: 'the grant of feat/grant is full-stop, and this write needs full-send',
          }),
        );
      }),
    ),
  );

  it.effect('fails once the grant expired', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        yield* startGrant(request, digest, storeFiles);
        yield* TestClock.adjust('90 minutes');

        const failure = yield* Effect.flip(checkGrant(check));

        expect(failure).toMatchObject({ _tag: 'GrantCheckError', reason: 'expired' });
      }),
    ),
  );

  it.effect('fails for a branch without a grant', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(checkGrant(check));

        expect(failure).toEqual(
          new GrantCheckError({
            reason: 'absent',
            message: 'feat/grant has no grant in this clone',
          }),
        );
      }),
    ),
  );
});
