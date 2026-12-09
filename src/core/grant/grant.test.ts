import { createHash } from 'node:crypto';
import { join } from 'node:path';

import { it } from '@effect/vitest';
import { Effect, FileSystem, PlatformError } from 'effect';
import { TestClock } from 'effect/testing';
import { describe, expect } from 'vitest';

import {
  findGrantFile,
  grantToken,
  inGrantRepository,
  readGrantFile,
} from '../../../tests/grantRepository.ts';
import { storeFiles } from '../../../tests/storeFiles.ts';
import { Git } from '../git.ts';
import type { LockFiles } from '../lock.ts';
import {
  checkGrant,
  endGrant,
  GrantBranchError,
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

const token = grantToken;

const request = {
  kind: 'full-stop',
  branch: 'feat/grant',
  task: 'Fix ME-2410',
  words: 'Full stop: fix ME-2410',
  source: 'owner',
} as const;

const planned = { ...request, repository: 'sQVe/fyr' };
const digest = digestPlannedGrant(planned);
const inRepository = inGrantRepository;

// Files whose removal of a lock fails, as when the disk goes away after the write.
const unreleasableFiles: LockFiles = {
  ...storeFiles,
  rmSync: (path, options) => {
    if (String(path).endsWith('.lock')) {
      throw new Error('disk gone');
    }

    storeFiles.rmSync(path, options);
  },
};

const grantFile = findGrantFile;

const record = { ...planned, startedAt: '2026-12-08T10:00:00.000Z', token };

// Writes `content` as the record in the file of `fileBranch`, as an edited or copied file would.
const writeRecord = (folder: string, fileBranch: string, content: Record<string, string>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const file = grantFile(folder, fileBranch);

    yield* fileSystem.makeDirectory(join(file, '..'), { recursive: true });
    yield* fileSystem.writeFileString(file, JSON.stringify(content));

    return file;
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

  it.effect('reads the ceiling only from the config of the clone', () =>
    inRepository(undefined, () =>
      Effect.gen(function* () {
        const outsideCeiling = {
          GIT_CONFIG_COUNT: '1',
          GIT_CONFIG_KEY_0: 'fyr.grant.max',
          GIT_CONFIG_VALUE_0: 'full-send',
        };

        const preview = yield* previewGrantStart(request).pipe(
          Effect.updateService(Git, (git) => ({
            run: (gitArguments, environment) =>
              git.run(gitArguments, { ...environment, ...outsideCeiling }),
          })),
        );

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

  it.effect('fails on a branch name that git refuses', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(previewGrantStart({ ...request, branch: 'two words' }));

        expect(failure).toEqual(
          new GrantBranchError({ message: "'two words' is not a valid branch name" }),
        );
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
          value: {
            outcome: 'started',
            grant: { ...planned, startedAt: '2026-12-08T10:00:00.000Z', token },
            expiresAt: '2026-12-08T11:30:00.000Z',
          },
          releaseProblem: undefined,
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

  it.effect('fails on a branch name that git refuses and writes nothing', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const branchRequest = { ...request, branch: '-x' };
        const branchDigest = digestPlannedGrant({ ...planned, branch: '-x' });
        const failure = yield* Effect.flip(startGrant(branchRequest, branchDigest, storeFiles));

        expect(failure).toEqual(
          new GrantBranchError({ message: "'-x' is not a valid branch name" }),
        );

        expect(yield* fileSystem.exists(grantFile(folder, '-x'))).toBe(false);
      }),
    ),
  );

  it.effect('refuses a kind above the ceiling and writes nothing', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const sendRequest = { ...request, kind: 'full-send' } as const;
        const sendDigest = digestPlannedGrant({ ...planned, kind: 'full-send' });
        const result = yield* startGrant(sendRequest, sendDigest, storeFiles);

        expect(result.value).toEqual({
          outcome: 'refused',
          refusals: [
            {
              tag: 'above-ceiling',
              message:
                'full-send is above full-stop, the highest kind that git config fyr.grant.max allows',
            },
          ],
        });

        expect(yield* fileSystem.exists(grantFile(folder, 'feat/grant'))).toBe(false);
      }),
    ),
  );

  it.effect('refuses full-send from a schedule under a full-send ceiling and writes nothing', () =>
    inRepository('full-send', (folder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const scheduledRequest = { ...request, kind: 'full-send', source: 'schedule' } as const;
        const scheduledPlan = { ...planned, kind: 'full-send', source: 'schedule' } as const;
        const scheduledDigest = digestPlannedGrant(scheduledPlan);
        const result = yield* startGrant(scheduledRequest, scheduledDigest, storeFiles);

        expect(result.value).toEqual({
          outcome: 'refused',
          refusals: [expect.objectContaining({ tag: 'scheduled-full-send' })],
        });

        expect(yield* fileSystem.exists(grantFile(folder, 'feat/grant'))).toBe(false);
      }),
    ),
  );

  it.effect('refuses the default branch and writes nothing', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const mainRequest = { ...request, branch: 'main' };
        const mainDigest = digestPlannedGrant({ ...planned, branch: 'main' });
        const result = yield* startGrant(mainRequest, mainDigest, storeFiles);

        expect(result.value).toEqual({
          outcome: 'refused',
          refusals: [
            {
              tag: 'default-branch',
              message: 'main is the default branch of sQVe/fyr; a grant covers a task branch',
            },
          ],
        });

        expect(yield* fileSystem.exists(grantFile(folder, 'main'))).toBe(false);
      }),
    ),
  );

  it.effect('refuses a repository without a default branch and writes nothing', () =>
    inGrantRepository(
      'full-stop',
      (folder) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const result = yield* startGrant(request, digest, storeFiles);

          expect(result.value).toEqual({
            outcome: 'refused',
            refusals: [expect.objectContaining({ tag: 'no-default-branch' })],
          });

          expect(yield* fileSystem.exists(grantFile(folder, 'feat/grant'))).toBe(false);
        }),
      () =>
        JSON.stringify({
          data: { repository: { nameWithOwner: 'sQVe/fyr', defaultBranchRef: null } },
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

        expect(result.value).toEqual({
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

        expect(result.value).toMatchObject({
          outcome: 'started',
          expiresAt: '2026-12-08T13:00:00.000Z',
        });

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

  it.effect('reads the repository and its default branch only under the lock', () => {
    const events: string[] = [];

    const recordingFiles: LockFiles = {
      ...storeFiles,
      linkSync: (existingPath, newPath) => {
        events.push('lock');
        storeFiles.linkSync(existingPath, newPath);
      },
    };

    const answerRepository = () => {
      events.push('gh');

      return JSON.stringify({
        data: { repository: { nameWithOwner: 'sQVe/fyr', defaultBranchRef: { name: 'main' } } },
      });
    };

    return inRepository(
      'full-stop',
      () =>
        Effect.gen(function* () {
          yield* startGrant(request, digest, recordingFiles);

          expect(events).toEqual(['lock', 'gh']);
        }),
      answerRepository,
    );
  });

  it.effect('keeps the written grant and reports a lock it could not release', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const result = yield* startGrant(request, digest, unreleasableFiles);

        expect(result.value.outcome).toBe('started');

        expect(result.releaseProblem).toBe(
          'the lock of the grant of feat/grant stays until this process ends: disk gone',
        );

        expect(yield* readGrantFile(folder, 'feat/grant')).toMatchObject({ token });
      }),
    ),
  );

  it.effect('fails with the failure of the step when the lock also cannot be released', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        const otherDigest = digestPlannedGrant({ ...planned, words: 'Full stop: fix ME-2411' });
        const failure = yield* Effect.flip(startGrant(request, otherDigest, unreleasableFiles));

        expect(failure).toBeInstanceOf(GrantDigestError);
      }),
    ),
  );

  it.effect('keeps the token from other local users: record 0600 and grants folder 0700', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const partModes: number[] = [];

        yield* startGrant(request, digest, storeFiles).pipe(
          Effect.updateService(FileSystem.FileSystem, (files) => ({
            ...files,
            rename: (from: string, to: string) =>
              files.stat(from).pipe(
                Effect.tap((info) => Effect.sync(() => partModes.push(info.mode & 0o777))),
                Effect.andThen(files.rename(from, to)),
              ),
          })),
        );

        const recordInfo = yield* fileSystem.stat(grantFile(folder, 'feat/grant'));
        const folderInfo = yield* fileSystem.stat(join(folder, '.git', 'fyr', 'grants'));

        expect(partModes).toEqual([0o600]);
        expect(recordInfo.mode & 0o777).toBe(0o600);
        expect(folderInfo.mode & 0o777).toBe(0o700);
      }),
    ),
  );

  it.effect('removes the part file when the rename of the record fails', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;

        const renameFailure = PlatformError.systemError({
          _tag: 'PermissionDenied',
          module: 'FileSystem',
          method: 'rename',
        });

        const start = startGrant(request, digest, storeFiles).pipe(
          Effect.updateService(FileSystem.FileSystem, (files) => ({
            ...files,
            rename: () => Effect.fail(renameFailure),
          })),
        );

        const failure = yield* Effect.flip(start);

        const names = yield* fileSystem.readDirectory(join(folder, '.git', 'fyr', 'grants'));

        expect(failure).toBe(renameFailure);
        expect(names.filter((name) => name.endsWith('.part'))).toEqual([]);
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

  it.effect('lists the grants while another process holds the lock of a branch', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const lockName = createHash('sha256').update('feat/b').digest('hex');

        yield* startOn('feat/a');

        yield* fileSystem.writeFileString(
          join(folder, '.git', 'fyr', 'grants', `${lockName}.lock`),
          String(process.pid),
        );

        const grants = yield* listActiveGrants(undefined);

        expect(grants.map(({ branch }) => branch)).toEqual(['feat/a']);
      }),
    ),
  );

  it.effect('fails on a start time that names no real instant', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const file = yield* writeRecord(folder, 'feat/grant', {
          ...record,
          startedAt: '2026-02-30T10:00:00.000Z',
        });

        const failure = yield* Effect.flip(listActiveGrants(undefined));

        expect(failure).toBeInstanceOf(GrantFileError);
        expect(failure.message).toContain(`the grant ${file} is unreadable: `);
        expect(failure.message).toContain("'2026-02-30T10:00:00.000Z' is not a real instant");
      }),
    ),
  );

  it.effect('fails on a start later than now, past a minute of clock skew', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const file = yield* writeRecord(folder, 'feat/grant', {
          ...record,
          startedAt: '2026-12-08T10:01:01.000Z',
        });

        const failure = yield* Effect.flip(listActiveGrants('feat/grant'));

        expect(failure).toEqual(
          new GrantFileError({
            message:
              `the grant ${file} is unreadable: it starts at 2026-12-08T10:01:01.000Z, ` +
              'after now, 2026-12-08T10:00:00.000Z',
          }),
        );
      }),
    ),
  );

  it.effect('lists a grant that starts within a minute of clock skew', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        yield* writeRecord(folder, 'feat/grant', {
          ...record,
          startedAt: '2026-12-08T10:01:00.000Z',
        });

        const grants = yield* listActiveGrants(undefined);

        expect(grants.map(({ startedAt }) => startedAt)).toEqual(['2026-12-08T10:01:00.000Z']);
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

        expect(yield* endGrant('feat/grant', token, storeFiles)).toEqual({
          value: { outcome: 'ended' },
          releaseProblem: undefined,
        });

        expect(yield* fileSystem.exists(grantFile(folder, 'feat/grant'))).toBe(false);
      }),
    ),
  );

  it.effect('removes a grant that starts in the future with its token', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;

        const file = yield* writeRecord(folder, 'feat/grant', {
          ...record,
          startedAt: '2026-12-08T12:00:00.000Z',
        });

        expect(yield* endGrant('feat/grant', token, storeFiles)).toEqual({
          value: { outcome: 'ended' },
          releaseProblem: undefined,
        });

        expect(yield* fileSystem.exists(file)).toBe(false);
      }),
    ),
  );

  it.effect('refuses a wrong token for a grant that starts in the future and keeps it', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;

        const file = yield* writeRecord(folder, 'feat/grant', {
          ...record,
          startedAt: '2026-12-08T12:00:00.000Z',
        });

        const result = yield* endGrant('feat/grant', 'cd'.repeat(16), storeFiles);

        expect(result.value).toEqual({
          outcome: 'refused',
          refusal: {
            tag: 'wrong-token',
            message: 'the token does not match the grant of feat/grant',
          },
        });

        expect(yield* fileSystem.exists(file)).toBe(true);
      }),
    ),
  );

  it.effect('removes an expired grant with its token', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        yield* startGrant(request, digest, storeFiles);
        yield* TestClock.adjust('2 hours');

        expect(yield* endGrant('feat/grant', token, storeFiles)).toEqual({
          value: { outcome: 'ended' },
          releaseProblem: undefined,
        });
      }),
    ),
  );

  it.effect('refuses a wrong token and keeps the grant', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;

        yield* startGrant(request, digest, storeFiles);

        const result = yield* endGrant('feat/grant', 'cd'.repeat(16), storeFiles);

        expect(result.value).toEqual({
          outcome: 'refused',
          refusal: {
            tag: 'wrong-token',
            message: 'the token does not match the grant of feat/grant',
          },
        });

        expect(yield* fileSystem.exists(grantFile(folder, 'feat/grant'))).toBe(true);
      }),
    ),
  );

  it.effect('removes the grant and reports a lock it could not release', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;

        yield* startGrant(request, digest, storeFiles);

        expect(yield* endGrant('feat/grant', token, unreleasableFiles)).toEqual({
          value: { outcome: 'ended' },
          releaseProblem:
            'the lock of the grant of feat/grant stays until this process ends: disk gone',
        });

        expect(yield* fileSystem.exists(grantFile(folder, 'feat/grant'))).toBe(false);
      }),
    ),
  );

  it.effect('says when the branch has no grant', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        const result = yield* endGrant('feat/grant', token, storeFiles);

        expect(result.value).toEqual({
          outcome: 'refused',
          refusal: { tag: 'no-grant', message: 'feat/grant has no grant in this clone' },
        });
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

  it.effect('fails on a record of another branch in the file of the branch', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const file = yield* writeRecord(folder, 'feat/grant', { ...record, branch: 'feat/other' });
        const failure = yield* Effect.flip(checkGrant(check));
        const message = `the grant ${file} is unreadable: it holds the grant of feat/other`;

        expect(failure).toEqual(new GrantFileError({ message }));
        expect(yield* Effect.flip(listActiveGrants('feat/grant'))).toEqual(failure);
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
