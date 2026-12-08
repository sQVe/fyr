import { createHash } from 'node:crypto';

import { describe, expect, test } from 'vitest';

import {
  describePlannedGrant,
  digestPlannedGrant,
  findGrantProblem,
  findStartRefusals,
  isExpired,
} from './record.ts';
import type { Grant, PlannedGrant } from './record.ts';

const planned: PlannedGrant = {
  kind: 'full-stop',
  branch: 'feat/grant',
  repository: 'sQVe/fyr',
  task: 'Fix ME-2410',
  words: 'Full stop: fix ME-2410',
  source: 'owner',
};

const startedAt = Date.UTC(2026, 11, 8, 10, 0, 0);
const minute = 60_000;

const grant: Grant = {
  ...planned,
  startedAt: new Date(startedAt).toISOString(),
  token: 'a'.repeat(32),
};

describe('describePlannedGrant', () => {
  test('prints the record that start writes, without its start time and token', () => {
    expect(describePlannedGrant({ ...planned, words: 'Full stop:\nfix "it"' })).toBe(
      [
        '{',
        '  "kind": "full-stop",',
        '  "branch": "feat/grant",',
        '  "repository": "sQVe/fyr",',
        '  "task": "Fix ME-2410",',
        '  "words": "Full stop:\\nfix \\"it\\"",',
        '  "source": "owner"',
        '}',
      ].join('\n'),
    );
  });
});

describe('digestPlannedGrant', () => {
  test('is the SHA-256 of the printed record', () => {
    const expected = createHash('sha256').update(describePlannedGrant(planned)).digest('hex');

    expect(digestPlannedGrant(planned)).toBe(expected);
  });

  test.each([
    ['kind', { kind: 'full-send' }],
    ['branch', { branch: 'feat/other' }],
    ['repository', { repository: 'sQVe/other' }],
    ['task', { task: 'Fix ME-2411' }],
    ['words', { words: 'Full stop: fix ME-2411' }],
    ['source', { source: 'schedule' }],
  ] as const)('changes when the %s changes', (_field, change) => {
    expect(digestPlannedGrant({ ...planned, ...change })).not.toBe(digestPlannedGrant(planned));
  });
});

describe('isExpired', () => {
  test('keeps a grant active until 90 minutes after its start', () => {
    expect(isExpired(grant, startedAt + 90 * minute - 1)).toBe(false);
  });

  test('ends a grant 90 minutes after its start', () => {
    expect(isExpired(grant, startedAt + 90 * minute)).toBe(true);
  });
});

describe('findStartRefusals', () => {
  const allowed = {
    planned,
    defaultBranch: 'main',
    ceiling: 'full-send',
    activeGrant: undefined,
  } as const;

  test('refuses nothing for a task branch under the ceiling without an active grant', () => {
    expect(findStartRefusals({ ...allowed, ceiling: 'full-stop' })).toEqual([]);
  });

  test('refuses every kind when the clone sets no ceiling', () => {
    expect(findStartRefusals({ ...allowed, ceiling: undefined })).toEqual([
      {
        tag: 'above-ceiling',
        message:
          'this clone allows no grant; the owner sets the highest kind with ' +
          '`git config fyr.grant.max full-stop` or `full-send`',
      },
    ]);
  });

  test('refuses full-send when the ceiling is full-stop', () => {
    const refusals = findStartRefusals({
      ...allowed,
      planned: { ...planned, kind: 'full-send' },
      ceiling: 'full-stop',
    });

    expect(refusals).toEqual([
      {
        tag: 'above-ceiling',
        message:
          'full-send is above full-stop, the highest kind that git config fyr.grant.max allows',
      },
    ]);
  });

  test('refuses full-send from a schedule, even under a full-send ceiling', () => {
    const refusals = findStartRefusals({
      ...allowed,
      planned: { ...planned, kind: 'full-send', source: 'schedule' },
    });

    expect(refusals).toEqual([
      {
        tag: 'scheduled-full-send',
        message: 'a schedule never grants full-send; it may grant full-stop',
      },
    ]);
  });

  test('allows full-stop from a schedule', () => {
    const scheduled = { ...planned, source: 'schedule' } as const;

    expect(findStartRefusals({ ...allowed, planned: scheduled })).toEqual([]);
  });

  test('refuses the default branch of the repository', () => {
    expect(findStartRefusals({ ...allowed, defaultBranch: 'feat/grant' })).toEqual([
      {
        tag: 'default-branch',
        message: 'feat/grant is the default branch of sQVe/fyr; a grant covers a task branch',
      },
    ]);
  });

  test('refuses every branch when the repository has no default branch', () => {
    expect(findStartRefusals({ ...allowed, defaultBranch: undefined })).toEqual([
      {
        tag: 'no-default-branch',
        message:
          'sQVe/fyr has no default branch on GitHub, so fyr cannot tell that feat/grant is ' +
          'a task branch',
      },
    ]);
  });

  test('refuses a branch that has an active grant', () => {
    expect(findStartRefusals({ ...allowed, activeGrant: grant })).toEqual([
      {
        tag: 'grant-active',
        message:
          'feat/grant has an active full-stop grant from 2026-12-08T10:00:00.000Z until ' +
          '2026-12-08T11:30:00.000Z',
      },
    ]);
  });

  test('lists every refusal, the ceiling first', () => {
    const refusals = findStartRefusals({
      planned: { ...planned, kind: 'full-send', source: 'schedule' },
      defaultBranch: 'feat/grant',
      ceiling: undefined,
      activeGrant: grant,
    });

    expect(refusals.map(({ tag }) => tag)).toEqual([
      'above-ceiling',
      'scheduled-full-send',
      'default-branch',
      'grant-active',
    ]);
  });
});

describe('findGrantProblem', () => {
  const request = {
    kind: 'full-stop',
    branch: 'feat/grant',
    repository: 'sQVe/fyr',
    token: grant.token,
  } as const;

  const now = startedAt + minute;

  test('accepts an active grant of the kind for the branch, repository and token', () => {
    expect(findGrantProblem(grant, request, now)).toBeUndefined();
  });

  test('accepts a full-send grant where full-stop is needed', () => {
    expect(findGrantProblem({ ...grant, kind: 'full-send' }, request, now)).toBeUndefined();
  });

  test('refuses an expired grant', () => {
    expect(findGrantProblem(grant, request, startedAt + 90 * minute)).toEqual({
      reason: 'expired',
      message: 'the grant of feat/grant expired at 2026-12-08T11:30:00.000Z',
    });
  });

  test('refuses a grant for another repository', () => {
    expect(findGrantProblem({ ...grant, repository: 'sQVe/other' }, request, now)).toEqual({
      reason: 'other-repository',
      message: 'the grant of feat/grant is for sQVe/other, not sQVe/fyr',
    });
  });

  test('refuses a token that does not match', () => {
    expect(findGrantProblem(grant, { ...request, token: 'b'.repeat(32) }, now)).toEqual({
      reason: 'wrong-token',
      message: 'the token does not match the grant of feat/grant',
    });
  });

  test('refuses a full-stop grant where full-send is needed', () => {
    expect(findGrantProblem(grant, { ...request, kind: 'full-send' }, now)).toEqual({
      reason: 'lower-kind',
      message: 'the grant of feat/grant is full-stop, and this write needs full-send',
    });
  });
});
