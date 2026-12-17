import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { it } from '@effect/vitest';
import { Effect, Result } from 'effect';
import type { FileSystem } from 'effect';
import { describe, expect } from 'vitest';

import { refuseGh } from '../../../tests/cliHarness.ts';
import { withGh } from '../../../tests/ghService.ts';
import { failLockRemoval, takeLock, withLockFiles } from '../../../tests/lockFiles.ts';
import { makeTemporaryFolder } from '../../../tests/temporaryFolders.ts';
import { withStateFolder } from '../../../tests/waitServices.ts';
import { PublishInputError } from './json.ts';
import { previewPlan, publishPlan, PublishLockError, PublishReleaseError } from './publish.ts';
import type { PublishCommand } from './publish.ts';
import type { Problem } from './targets.ts';

type ChangeFiles = (files: FileSystem.FileSystem) => FileSystem.FileSystem;

const url = 'https://example.test/pull/1';
const planText = JSON.stringify(['first']);
const planDigest = createHash('sha256').update(planText).digest('hex');
const otherDigest = 'f'.repeat(64);
const readText = JSON.stringify('judged');
const readDigest = createHash('sha256').update(readText).digest('hex');
const changedReadText = JSON.stringify('changed');
const changedReadDigest = createHash('sha256').update(changedReadText).digest('hex');

// A command whose plan is the list of its writes, and whose writes only record that they were sent.
const makeFixture = (problems: Problem[] = []) => {
  const folder = makeTemporaryFolder('fyr-publish-');
  const stateFolder = join(folder, 'fyr', 'fake');
  const planPath = join(folder, 'plan.json');
  const readPath = join(folder, 'read.json');
  const sent: string[] = [];

  writeFileSync(planPath, planText);
  writeFileSync(readPath, readText);

  const command: PublishCommand<string[], string[], string, undefined> = {
    parsePlan: (value) => value as string[],
    findRead: () => ({ file: { path: readPath, sha256: readDigest }, name: 'the read' }),
    loadWrites: (plan) => Effect.succeed(plan),
    findUrl: () => url,
    findNotes: () => [],
    lockFolder: 'fake',
    findLock: () => ({
      id: 'target-1',
      describeHolder: (holder) => `process ${holder} holds the target`,
    }),
    preflight: (writes) => {
      const checked =
        problems.length > 0
          ? ({ outcome: 'stopped', problems } as const)
          : ({ outcome: 'clear', writes, live: undefined } as const);

      return Effect.succeed(checked);
    },
    makeSender: () => (write) => ({
      recheck: Effect.succeed('planned'),
      readTarget: Effect.succeed('planned'),
      send: Effect.sync(() => {
        sent.push(write);
      }),
      isUnsafeToRepeat: false,
    }),
    describeReports: (result) => `described a ${result.outcome} run`,
  };

  return { planPath, readPath, stateFolder, sent, command };
};

const refusedRead = (readPath: string) =>
  new PublishInputError({
    message: `the read ${readPath} has the digest ${changedReadDigest}, and the plan names ${readDigest}`,
  });

const publish = (
  fixture: ReturnType<typeof makeFixture>,
  digest: string,
  changeFiles: ChangeFiles = (files) => files,
) =>
  publishPlan(fixture.planPath, digest, fixture.command).pipe(
    withLockFiles(changeFiles),
    Effect.provide(NodeFileSystem.layer),
    withStateFolder(fixture.stateFolder),
    withGh(refuseGh),
    Effect.result,
  );

describe('previewPlan', () => {
  it.effect('gives the writes with the digest of the plan file, and sends none', () =>
    Effect.gen(function* () {
      const fixture = makeFixture();

      const preview = yield* previewPlan(fixture.planPath, fixture.command).pipe(
        Effect.provide(NodeFileSystem.layer),
        withStateFolder(fixture.stateFolder),
        withGh(refuseGh),
      );

      expect(preview).toEqual({
        outcome: 'clear',
        url,
        notes: [],
        writes: ['first'],
        digest: planDigest,
      });

      expect(fixture.sent).toEqual([]);
    }),
  );

  it.effect('refuses a read that changed since the plan named it', () =>
    Effect.gen(function* () {
      const fixture = makeFixture();

      writeFileSync(fixture.readPath, changedReadText);

      const preview = yield* previewPlan(fixture.planPath, fixture.command).pipe(
        Effect.provide(NodeFileSystem.layer),
        withStateFolder(fixture.stateFolder),
        withGh(refuseGh),
        Effect.result,
      );

      expect(preview).toEqual(Result.fail(refusedRead(fixture.readPath)));
      expect(fixture.sent).toEqual([]);
    }),
  );
});

describe('publishPlan', () => {
  it.effect('sends the writes of the plan file that has the given digest', () =>
    Effect.gen(function* () {
      const fixture = makeFixture();

      expect(yield* publish(fixture, planDigest)).toEqual(
        Result.succeed({
          outcome: 'published',
          reports: [{ write: 'first', outcome: 'landed' }],
          url,
          notes: [],
        }),
      );

      expect(fixture.sent).toEqual(['first']);
    }),
  );

  it.effect('refuses a plan file with another digest before any write', () =>
    Effect.gen(function* () {
      const fixture = makeFixture();

      expect(yield* publish(fixture, otherDigest)).toEqual(
        Result.fail(
          new PublishInputError({
            message:
              `the plan ${fixture.planPath} has the digest ${planDigest}, ` +
              `and the given digest is ${otherDigest}; preview the plan again`,
          }),
        ),
      );

      expect(fixture.sent).toEqual([]);
    }),
  );

  it.effect('refuses a read that changed since the plan named it, and sends nothing', () =>
    Effect.gen(function* () {
      const fixture = makeFixture();

      writeFileSync(fixture.readPath, changedReadText);

      expect(yield* publish(fixture, planDigest)).toEqual(
        Result.fail(refusedRead(fixture.readPath)),
      );

      expect(fixture.sent).toEqual([]);
    }),
  );

  it.effect('sends nothing when the preflight stops', () =>
    Effect.gen(function* () {
      const problem: Problem = { kind: 'drift', text: 'the target moved' };
      const fixture = makeFixture([problem]);

      expect(yield* publish(fixture, planDigest)).toEqual(
        Result.succeed({ outcome: 'stopped', problems: [problem] }),
      );

      expect(fixture.sent).toEqual([]);
    }),
  );

  it.effect('refuses a second holder of the lock, and sends nothing', () =>
    Effect.gen(function* () {
      const fixture = makeFixture();

      yield* takeLock(fixture.stateFolder, 'target-1');

      expect(yield* publish(fixture, planDigest)).toEqual(
        Result.fail(new PublishLockError({ message: `process ${process.pid} holds the target` })),
      );

      expect(fixture.sent).toEqual([]);
    }),
  );

  it.effect('reports the writes that went out when the lock stays', () =>
    Effect.gen(function* () {
      const fixture = makeFixture();

      const result = yield* publish(
        fixture,
        planDigest,
        failLockRemoval('EACCES: permission denied'),
      );

      const failure = Result.isFailure(result) ? result.failure : undefined;

      expect(failure).toBeInstanceOf(PublishReleaseError);

      expect(result).toMatchObject({
        failure: { reports: 'described a published run', tag: 'done' },
      });

      expect(fixture.sent).toEqual(['first']);
    }),
  );

  it.effect('reports the problems that stopped the run when the lock stays', () =>
    Effect.gen(function* () {
      const fixture = makeFixture([{ kind: 'drift', text: 'the target moved' }]);

      const result = yield* publish(
        fixture,
        planDigest,
        failLockRemoval('EACCES: permission denied'),
      );

      expect(result).toMatchObject({
        failure: { reports: 'Drift: the target moved\n', tag: 'drift' },
      });

      expect(fixture.sent).toEqual([]);
    }),
  );
});
