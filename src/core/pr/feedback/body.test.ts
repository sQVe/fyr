import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { refuseGit } from '../../../../tests/cliHarness.ts';
import { withGh } from '../../../../tests/ghService.ts';
import { withGit } from '../../../../tests/gitService.ts';
import { sendWrites } from '../../publish/send.ts';
import { GhCommandError } from '../gh/gh.ts';
import { checkBodyTarget, makeBodyWriter } from './body.ts';

describe('checkBodyTarget', () => {
  test.each([
    ['the body of the document', 'Old body.', 'planned'],
    ['the planned body', 'New body.', 'already'],
  ] as const)('gives the edit its state when the live body is %s', (_name, liveBody, state) => {
    expect(checkBodyTarget('Old body.', 'New body.', liveBody)).toEqual({
      kind: 'body',
      state,
      from: 'Old body.',
      to: 'New body.',
    });
  });

  test('reports a live body that is neither as drift', () => {
    expect(checkBodyTarget('Old body.', 'New body.', 'Edited body.')).toEqual({
      kind: 'drift',
      text: 'the body of the pull request changed since the document was read',
    });
  });
});

const failGh = () => {
  throw new GhCommandError({ message: 'gh: HTTP 502', exitStatus: 1 });
};

describe('makeBodyWriter', () => {
  it.effect('counts a failed edit that the body does not show as not sent', () =>
    Effect.gen(function* () {
      // The recheck clears the edit, and the read after the failed call finds the old body.
      const recheck = Effect.succeed('planned' as const);
      const readTarget = Effect.succeed('planned' as const);

      const result = yield* sendWrites(['body'], () => ({
        ...makeBodyWriter('pull-request-1', 'New body.'),
        recheck,
        readTarget,
      })).pipe(withGh(failGh), withGit(refuseGit), Effect.provide(NodeFileSystem.layer));

      expect(result).toMatchObject({ reports: [{ outcome: 'not sent' }], stop: 'failed-call' });
    }),
  );
});
