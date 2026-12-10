import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import {
  headPullRequestOf,
  makePublishWorld,
  startGrant,
  withWorld,
} from '../../../../tests/publishWorld.ts';
import type { PublishWorld } from '../../../../tests/publishWorld.ts';
import { findApproval } from './approval.ts';
import type { ApprovalRequest } from './approval.ts';

const afterExpiry = 91 * 60 * 1000;
const wrongToken = 'ab'.repeat(16);

const requestOf = (changes: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  branch: 'feat/read',
  headRepository: 'sQVe/fyr',
  live: {
    nameWithOwner: 'sQVe/fyr',
    repositoryUrl: 'https://github.com/sQVe/fyr',
    viewer: 'sQVe',
    pullRequests: [],
  },
  pullRequest: headPullRequestOf(),
  push: undefined,
  ...changes,
});

const needsApproval = (text: string) => ({ kind: 'needs-approval', text });

const approve = (world: PublishWorld, token: string | undefined, request = requestOf()) =>
  findApproval(token, request).pipe(withWorld(world));

describe('findApproval', () => {
  it.effect('needs no grant for a write without a token', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const request = requestOf({ headRepository: 'octocat/fyr' });

      expect(yield* approve(world, undefined, request)).toBeUndefined();
    }),
  );

  it.effect.each<[string, Partial<ApprovalRequest>]>([
    ['the own pull request', {}],
    ['a pull request that does not exist yet', { pullRequest: undefined }],
  ])('covers %s under an active grant', ([_name, changes]) =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const token = yield* startGrant(world);

      expect(yield* approve(world, token, requestOf(changes))).toBeUndefined();
    }),
  );

  it.effect('needs approval without a grant', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();

      expect(yield* approve(world, wrongToken)).toEqual(
        needsApproval('feat/read has no grant in this clone'),
      );
    }),
  );

  it.effect('needs approval with a wrong token', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();

      yield* startGrant(world);

      expect(yield* approve(world, wrongToken)).toEqual(
        needsApproval('the token does not match the grant of feat/read'),
      );
    }),
  );

  it.effect('needs approval after the grant expired', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const token = yield* startGrant(world);

      world.time += afterExpiry;

      expect(yield* approve(world, token)).toEqual(
        needsApproval('the grant of feat/read expired at 2026-12-10T11:30:00.000Z'),
      );
    }),
  );

  it.effect.each<[string, Partial<ApprovalRequest>, string]>([
    [
      'a pull request by another user',
      { pullRequest: headPullRequestOf({ author: 'octocat' }) },
      '#30 is by octocat, and a grant covers only the pull requests of sQVe',
    ],
    [
      'the pull request of a deleted account',
      { pullRequest: headPullRequestOf({ author: undefined }) },
      '#30 is by a deleted account, and a grant covers only the pull requests of sQVe',
    ],
    [
      'a head in another repository',
      { headRepository: 'octocat/fyr' },
      'the head is in octocat/fyr, and a grant covers a branch of sQVe/fyr',
    ],
  ])('needs approval for %s under an active grant', ([_name, changes, problem]) =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const token = yield* startGrant(world);

      expect(yield* approve(world, token, requestOf(changes))).toEqual(needsApproval(problem));
    }),
  );
});
