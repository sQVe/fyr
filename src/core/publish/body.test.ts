import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { refuseGit } from '../../../tests/cliHarness.ts';
import { withGh } from '../../../tests/ghService.ts';
import { withGit } from '../../../tests/gitService.ts';
import { GhCommandError } from '../pr/gh/gh.ts';
import { makeBodyWriter } from './body.ts';
import { sendWrites } from './send.ts';

const failGh = () => {
  throw new GhCommandError({ message: 'gh: HTTP 502', exitStatus: 1 });
};

describe('makeBodyWriter', () => {
  it.effect('counts a failed edit that the body does not show as not sent', () =>
    Effect.gen(function* () {
      const planned = Effect.succeed('planned' as const);

      const result = yield* sendWrites(['body'], () => ({
        ...makeBodyWriter('pull-request-1', 'New body.'),
        recheck: planned,
        readTarget: planned,
      })).pipe(withGh(failGh), withGit(refuseGit));

      expect(result).toMatchObject({ reports: [{ outcome: 'not sent' }], stop: 'failed-call' });
    }),
  );
});
