import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { SecureRandom } from 'effect/crypto';
import { describe, expect } from 'vitest';

import { baseHead, head, pullRequestId } from '../../../../tests/pullRequestResponse.ts';
import { makeTemporaryFolder } from '../../../../tests/temporaryFolders.ts';
import type { Snapshot } from '../events.ts';
import { loadSnapshot, SavedStateError, saveSnapshot } from './store.ts';

const storeLayers = Layer.merge(NodeFileSystem.layer, SecureRandom.layerWebCrypto);

const otherId = 'PR_kwDOWDyK-M6otHer';
const stateName = `${pullRequestId}.json`;

const snapshot: Snapshot = {
  head,
  baseHead,
  state: 'open',
  mergeState: 'BLOCKED',
  checks: [
    { name: 'Check', state: 'passed', appId: 15_368 },
    { name: 'Changeset required', state: 'missing' },
  ],
  botReviewIds: ['review-2', 'review-1'],
  activityIds: ['comment-1', 'review-1'],
};

// The snapshot as its file holds it.
const savedSnapshot = { version: 1, ...snapshot };

describe('saveSnapshot and loadSnapshot', () => {
  it.effect('loads nothing when no snapshot was saved', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');

      expect(yield* loadSnapshot(folder, pullRequestId)).toBeUndefined();
    }).pipe(Effect.provide(storeLayers)),
  );

  it.effect('loads the snapshot that was saved for the pull request', () =>
    Effect.gen(function* () {
      const folder = join(makeTemporaryFolder('fyr-wait-'), 'fyr/pr-wait');

      yield* saveSnapshot(folder, pullRequestId, snapshot);
      yield* saveSnapshot(folder, otherId, { ...snapshot, state: 'merged' });

      expect(yield* loadSnapshot(folder, pullRequestId)).toEqual(snapshot);
      expect(readdirSync(folder)).toHaveLength(2);
      expect(existsSync(join(folder, stateName))).toBe(true);
    }).pipe(Effect.provide(storeLayers)),
  );

  it.effect('replaces the snapshot that was saved before', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      const later: Snapshot = { ...snapshot, state: 'closed', checks: [], activityIds: [] };

      yield* saveSnapshot(folder, pullRequestId, snapshot);
      yield* saveSnapshot(folder, pullRequestId, later);

      expect(yield* loadSnapshot(folder, pullRequestId)).toEqual(later);
      expect(readdirSync(folder)).toEqual([stateName]);
    }).pipe(Effect.provide(storeLayers)),
  );

  it.effect('refuses a file that is not JSON and names it', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      writeFileSync(join(folder, stateName), '{"head":');

      const failure = yield* Effect.flip(loadSnapshot(folder, pullRequestId));

      expect(failure).toEqual(
        new SavedStateError({
          message: `the saved state in ${join(folder, stateName)} is not JSON; delete the file to start again`,
        }),
      );
    }).pipe(Effect.provide(storeLayers)),
  );

  it.effect.each([
    { name: 'a value that is not an object', saved: [savedSnapshot] },
    { name: 'nothing', saved: null },
    { name: 'a head that is not a string', saved: { ...savedSnapshot, head: 42 } },
    { name: 'a base head that is not a string', saved: { ...savedSnapshot, baseHead: 42 } },
    { name: 'a base head that is nothing', saved: { ...savedSnapshot, baseHead: null } },
    { name: 'a state it does not know', saved: { ...savedSnapshot, state: 'draft' } },
    {
      name: 'a state that is the name of an object method',
      saved: { ...savedSnapshot, state: 'toString' },
    },
    { name: 'a merge state that is not a string', saved: { ...savedSnapshot, mergeState: null } },
    { name: 'checks that are not a list', saved: { ...savedSnapshot, checks: {} } },
    { name: 'a check that is not an object', saved: { ...savedSnapshot, checks: ['Check'] } },
    { name: 'a check that is nothing', saved: { ...savedSnapshot, checks: [null] } },
    { name: 'a check that is a list', saved: { ...savedSnapshot, checks: [[]] } },
    {
      name: 'a check without a name',
      saved: { ...savedSnapshot, checks: [{ state: 'passed' }] },
    },
    {
      name: 'a check in a state it does not know',
      saved: { ...savedSnapshot, checks: [{ name: 'Check', state: 'green' }] },
    },
    {
      name: 'a check whose app is not a number',
      saved: { ...savedSnapshot, checks: [{ name: 'Check', state: 'passed', appId: '15368' }] },
    },
    {
      name: 'a check whose app is nothing',
      saved: { ...savedSnapshot, checks: [{ name: 'Check', state: 'passed', appId: null }] },
    },
    {
      name: 'a check whose state is not a string',
      saved: { ...savedSnapshot, checks: [{ name: 'Check', state: 1 }] },
    },
    {
      name: 'a check whose state is a list that names a state',
      saved: { ...savedSnapshot, checks: [{ name: 'Check', state: ['passed'] }] },
    },
    {
      name: 'a state that is a list that names a state',
      saved: { ...savedSnapshot, state: ['open'] },
    },
    {
      name: 'bot reviews that are not a list',
      saved: { ...savedSnapshot, botReviewIds: 'review-1' },
    },
    { name: 'a bot review that is not a string', saved: { ...savedSnapshot, botReviewIds: [7] } },
    {
      name: 'the bots of an earlier format in place of their reviews',
      saved: { ...savedSnapshot, botReviewIds: undefined, botsOnHead: ['github-actions'] },
    },
    { name: 'activity that is not a list', saved: { ...savedSnapshot, activityIds: null } },
    { name: 'activity that is not a string', saved: { ...savedSnapshot, activityIds: [{}] } },
    { name: 'a key it does not know', saved: { ...savedSnapshot, reviewers: [] } },
    {
      name: 'a check with a key it does not know',
      saved: { ...savedSnapshot, checks: [{ name: 'Check', state: 'passed', url: 'link' }] },
    },
  ])('refuses a file that holds $name', ({ saved }) =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      writeFileSync(join(folder, stateName), JSON.stringify(saved));

      const failure = yield* Effect.flip(loadSnapshot(folder, pullRequestId));

      expect(failure).toEqual(
        new SavedStateError({
          message:
            `the saved state in ${join(folder, stateName)} is not a snapshot of a pull request; ` +
            'delete the file to start again',
        }),
      );
    }).pipe(Effect.provide(storeLayers)),
  );

  it.effect('loads the frozen snapshot of version 1', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');

      copyFileSync(new URL('fixtures/snapshot-1.json', import.meta.url), join(folder, stateName));

      expect(yield* loadSnapshot(folder, pullRequestId)).toEqual(snapshot);
    }).pipe(Effect.provide(storeLayers)),
  );

  it.effect('saves the snapshot with the version of its format', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');

      yield* saveSnapshot(folder, pullRequestId, snapshot);

      expect(JSON.parse(readFileSync(join(folder, stateName), 'utf8'))).toEqual(savedSnapshot);
    }).pipe(Effect.provide(storeLayers)),
  );

  it.effect.each([
    { name: 'no version', saved: snapshot, problem: 'has no version' },
    {
      name: 'a later version',
      saved: { ...snapshot, version: 2 },
      problem: 'has the version 2, and this fyr reads only version 1',
    },
    {
      name: 'a version that is text',
      saved: { ...snapshot, version: '1' },
      problem: 'has a version that is not a number, and this fyr reads only version 1',
    },
  ])('refuses a file with $name and says to run the watcher again', ({ saved, problem }) =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      const stateFile = join(folder, stateName);
      writeFileSync(stateFile, JSON.stringify(saved));

      const failure = yield* Effect.flip(loadSnapshot(folder, pullRequestId));

      expect(failure).toEqual(
        new SavedStateError({
          message: `the saved state in ${stateFile} ${problem}; delete the file and run the same fyr pr wait command again`,
        }),
      );
    }).pipe(Effect.provide(storeLayers)),
  );

  it.effect('refuses a version nested too deep to print and still says to run again', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      const stateFile = join(folder, stateName);
      const version = `${'['.repeat(20_000)}${']'.repeat(20_000)}`;

      writeFileSync(stateFile, `{"version":${version}}`);

      const failure = yield* Effect.flip(loadSnapshot(folder, pullRequestId));

      expect(failure).toEqual(
        new SavedStateError({
          message:
            `the saved state in ${stateFile} has a version that is not a number, and this fyr reads only version 1; ` +
            'delete the file and run the same fyr pr wait command again',
        }),
      );
    }).pipe(Effect.provide(storeLayers)),
  );

  it.effect.each(['passed', 'failed', 'pending', 'skipped', 'neutral', 'missing'] as const)(
    'loads a check that is %s',
    (state) =>
      Effect.gen(function* () {
        const folder = makeTemporaryFolder('fyr-wait-');
        const saved: Snapshot = { ...snapshot, checks: [{ name: 'Check', state }] };

        yield* saveSnapshot(folder, pullRequestId, saved);

        expect(yield* loadSnapshot(folder, pullRequestId)).toEqual(saved);
      }).pipe(Effect.provide(storeLayers)),
  );

  it.effect('loads a snapshot of a pull request whose base branch is gone', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      const saved: Snapshot = { ...snapshot, baseHead: undefined };

      yield* saveSnapshot(folder, pullRequestId, saved);

      expect(yield* loadSnapshot(folder, pullRequestId)).toEqual(saved);
    }).pipe(Effect.provide(storeLayers)),
  );

  it.effect.each(['open', 'merged', 'closed'] as const)(
    'loads a pull request that is %s',
    (state) =>
      Effect.gen(function* () {
        const folder = makeTemporaryFolder('fyr-wait-');

        yield* saveSnapshot(folder, pullRequestId, { ...snapshot, state });

        expect(yield* loadSnapshot(folder, pullRequestId)).toEqual({ ...snapshot, state });
      }).pipe(Effect.provide(storeLayers)),
  );
});
