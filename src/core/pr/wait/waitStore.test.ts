import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { baseHead, head, pullRequestId } from '../../../../tests/pullRequestResponse.ts';
import { storeFiles } from '../../../../tests/storeFiles.ts';
import { makeTemporaryFolder } from '../../../../tests/temporaryFolders.ts';
import type { Snapshot } from '../events.ts';
import { loadSnapshot, saveSnapshot } from './waitStore.ts';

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

describe('saveSnapshot and loadSnapshot', () => {
  test('loads nothing when no snapshot was saved', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    expect(loadSnapshot(folder, pullRequestId, storeFiles)).toBeUndefined();
  });

  test('loads the snapshot that was saved for the pull request', () => {
    const folder = join(makeTemporaryFolder('fyr-wait-'), 'fyr/pr-wait');

    saveSnapshot(folder, pullRequestId, snapshot, storeFiles);
    saveSnapshot(folder, otherId, { ...snapshot, state: 'merged' }, storeFiles);

    expect(loadSnapshot(folder, pullRequestId, storeFiles)).toEqual(snapshot);
    expect(readdirSync(folder)).toHaveLength(2);
    expect(existsSync(join(folder, stateName))).toBe(true);
  });

  test('replaces the snapshot that was saved before', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const later: Snapshot = { ...snapshot, state: 'closed', checks: [], activityIds: [] };

    saveSnapshot(folder, pullRequestId, snapshot, storeFiles);
    saveSnapshot(folder, pullRequestId, later, storeFiles);

    expect(loadSnapshot(folder, pullRequestId, storeFiles)).toEqual(later);
    expect(readdirSync(folder)).toEqual([stateName]);
  });

  test('refuses a file that is not JSON and names it', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    writeFileSync(join(folder, stateName), '{"head":');

    expect(() => loadSnapshot(folder, pullRequestId, storeFiles)).toThrow(
      new Error(
        `the saved state in ${join(folder, stateName)} is not JSON; delete the file to start again`,
      ),
    );
  });

  test.each([
    { name: 'a value that is not an object', saved: [snapshot] },
    { name: 'nothing', saved: null },
    { name: 'a head that is not a string', saved: { ...snapshot, head: 42 } },
    { name: 'a base head that is not a string', saved: { ...snapshot, baseHead: 42 } },
    { name: 'a base head that is nothing', saved: { ...snapshot, baseHead: null } },
    { name: 'a state it does not know', saved: { ...snapshot, state: 'draft' } },
    {
      name: 'a state that is the name of an object method',
      saved: { ...snapshot, state: 'toString' },
    },
    { name: 'a merge state that is not a string', saved: { ...snapshot, mergeState: null } },
    { name: 'checks that are not a list', saved: { ...snapshot, checks: {} } },
    { name: 'a check that is not an object', saved: { ...snapshot, checks: ['Check'] } },
    { name: 'a check that is nothing', saved: { ...snapshot, checks: [null] } },
    { name: 'a check that is a list', saved: { ...snapshot, checks: [[]] } },
    {
      name: 'a check without a name',
      saved: { ...snapshot, checks: [{ state: 'passed' }] },
    },
    {
      name: 'a check in a state it does not know',
      saved: { ...snapshot, checks: [{ name: 'Check', state: 'green' }] },
    },
    {
      name: 'a check whose app is not a number',
      saved: { ...snapshot, checks: [{ name: 'Check', state: 'passed', appId: '15368' }] },
    },
    {
      name: 'a check whose app is nothing',
      saved: { ...snapshot, checks: [{ name: 'Check', state: 'passed', appId: null }] },
    },
    {
      name: 'a check whose state is not a string',
      saved: { ...snapshot, checks: [{ name: 'Check', state: 1 }] },
    },
    {
      name: 'a check whose state is a list that names a state',
      saved: { ...snapshot, checks: [{ name: 'Check', state: ['passed'] }] },
    },
    { name: 'a state that is a list that names a state', saved: { ...snapshot, state: ['open'] } },
    { name: 'bot reviews that are not a list', saved: { ...snapshot, botReviewIds: 'review-1' } },
    { name: 'a bot review that is not a string', saved: { ...snapshot, botReviewIds: [7] } },
    {
      name: 'the bots of an earlier format in place of their reviews',
      saved: { ...snapshot, botReviewIds: undefined, botsOnHead: ['github-actions'] },
    },
    { name: 'activity that is not a list', saved: { ...snapshot, activityIds: null } },
    { name: 'activity that is not a string', saved: { ...snapshot, activityIds: [{}] } },
  ])('refuses a file that holds $name', ({ saved }) => {
    const folder = makeTemporaryFolder('fyr-wait-');
    writeFileSync(join(folder, stateName), JSON.stringify(saved));

    expect(() => loadSnapshot(folder, pullRequestId, storeFiles)).toThrow(
      new Error(
        `the saved state in ${join(folder, stateName)} is not a snapshot of a pull request; ` +
          'delete the file to start again',
      ),
    );
  });

  test.each(['passed', 'failed', 'pending', 'skipped', 'neutral', 'missing'] as const)(
    'loads a check that is %s',
    (state) => {
      const folder = makeTemporaryFolder('fyr-wait-');
      const saved: Snapshot = { ...snapshot, checks: [{ name: 'Check', state }] };

      saveSnapshot(folder, pullRequestId, saved, storeFiles);

      expect(loadSnapshot(folder, pullRequestId, storeFiles)).toEqual(saved);
    },
  );

  test('loads a snapshot of a pull request whose base branch is gone', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const saved: Snapshot = { ...snapshot, baseHead: undefined };

    saveSnapshot(folder, pullRequestId, saved, storeFiles);

    expect(loadSnapshot(folder, pullRequestId, storeFiles)).toEqual(saved);
  });

  test.each(['open', 'merged', 'closed'] as const)('loads a pull request that is %s', (state) => {
    const folder = makeTemporaryFolder('fyr-wait-');

    saveSnapshot(folder, pullRequestId, { ...snapshot, state }, storeFiles);

    expect(loadSnapshot(folder, pullRequestId, storeFiles)).toEqual({ ...snapshot, state });
  });
});
