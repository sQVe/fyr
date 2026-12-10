import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { refuseGh } from '../../../tests/cliHarness.ts';
import { withGh } from '../../../tests/ghService.ts';
import { withGit } from '../../../tests/gitService.ts';
import { GitCommandError } from '../git.ts';
import { makeLeasedPush, makePushWriter } from './push.ts';
import { sendWrites } from './send.ts';

const push = makeLeasedPush({
  sha: '2'.repeat(40),
  url: 'https://github.com/sQVe/fyr',
  branch: 'feat/read',
  lease: '1'.repeat(40),
});

const failGit = () => {
  throw new GitCommandError({
    message: 'the remote end hung up',
    exitStatus: 128,
    isToolMissing: false,
  });
};

describe('makePushWriter', () => {
  it.effect('counts a failed push that the branch does not show as not sent', () =>
    Effect.gen(function* () {
      const planned = Effect.succeed('planned' as const);
      const readHead = Effect.succeed('1'.repeat(40));

      const result = yield* sendWrites(['push'], () => ({
        ...makePushWriter(push, readHead),
        recheck: planned,
        readTarget: planned,
      })).pipe(withGh(refuseGh), withGit(failGit));

      expect(result).toMatchObject({ reports: [{ outcome: 'not sent' }], stop: 'failed-call' });
    }),
  );
});
