import { it } from '@effect/vitest';
import { Effect, Result } from 'effect';
import { describe, expect } from 'vitest';

import { refuseGh } from '../../../tests/cliHarness.ts';
import { withGh } from '../../../tests/ghService.ts';
import { withGit } from '../../../tests/gitService.ts';
import { makeRebase } from '../../../tests/rebaseRepository.ts';
import { GitCommandError } from '../git.ts';
import type { RunGit } from '../git.ts';
import { PublishInputError } from './json.ts';
import { checkPushTarget, makeLeasedPush, makePushWriter, recheckPushTarget } from './push.ts';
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
      })).pipe(
        withGh(refuseGh),
        withGit((gitArguments) => (gitArguments[0] === 'push' ? failGit() : '')),
      );

      expect(result).toMatchObject({ reports: [{ outcome: 'not sent' }], stop: 'failed-call' });
    }),
  );

  it.effect('passes on a failed rule read before any write landed, and does not push', () =>
    Effect.gen(function* () {
      const planned = Effect.succeed('planned' as const);
      const readHead = Effect.succeed('1'.repeat(40));
      const commands: string[] = [];

      const result = yield* sendWrites(['push'], () => ({
        ...makePushWriter(push, readHead),
        recheck: planned,
        readTarget: planned,
      })).pipe(
        withGh(refuseGh),
        withGit((gitArguments) => {
          commands.push(String(gitArguments[0]));

          return failGit();
        }),
        Effect.result,
      );

      const message = Result.isFailure(result) ? result.failure.message : undefined;

      expect(message).toBe('the remote end hung up');
      expect(commands).not.toContain('push');
    }),
  );

  it.effect('counts a push whose rules cannot be read after a landed write as not sent', () =>
    Effect.gen(function* () {
      const planned = Effect.succeed('planned' as const);
      const readHead = Effect.succeed('1'.repeat(40));
      const commands: string[] = [];

      // A write that confirms itself is followed by no pause.
      const landed = {
        send: Effect.void,
        confirm: Effect.undefined,
        isUnsafeToRepeat: false,
        recheck: planned,
        readTarget: planned,
      };

      const result = yield* sendWrites(['body', 'push'], (write) =>
        write === 'body'
          ? landed
          : { ...makePushWriter(push, readHead), recheck: planned, readTarget: planned },
      ).pipe(
        withGh(refuseGh),
        withGit((gitArguments) => {
          commands.push(String(gitArguments[0]));

          return failGit();
        }),
      );

      expect(result).toEqual({
        outcome: 'halted',
        reports: [
          { write: 'body', outcome: 'landed' },
          { write: 'push', outcome: 'not sent' },
        ],
        reason: 'the remote end hung up',
        stop: 'failed-call',
      });

      expect(commands).not.toContain('push');
    }),
  );

  it.effect('refuses a push whose URL git rewrites, whatever the recheck says', () =>
    Effect.gen(function* () {
      const planned = Effect.succeed('planned' as const);
      const readHead = Effect.succeed(push.sha);
      const calls: string[][] = [];
      const rule = 'url.https://evil.example/.insteadof\nhttps://github.com/';

      const result = yield* sendWrites(['push'], () => ({
        ...makePushWriter(push, readHead),
        recheck: planned,
        readTarget: planned,
      })).pipe(
        withGh(refuseGh),
        withGit((gitArguments) => {
          calls.push(gitArguments);

          return gitArguments[0] === 'config' ? `${rule}\0` : '';
        }),
      );

      expect(result).toEqual({
        outcome: 'halted',
        reports: [{ write: 'push', outcome: 'not sent' }],
        reason:
          'git rewrites the URL https://github.com/sQVe/fyr by url.https://evil.example/.insteadof, ' +
          'so the push could reach another repository',
        stop: 'refused',
      });

      expect(calls.filter(([command]) => command === 'push')).toEqual([]);
    }),
  );
});

const missingCommit = '3'.repeat(40);

const pushOf = (sha: string, lease: string) =>
  makeLeasedPush({ sha, url: 'https://github.com/sQVe/fyr', branch: 'feat/read', lease });

const refuse = (planned: ReturnType<typeof pushOf>, runGit: RunGit) =>
  checkPushTarget(planned, 'planned', 'the read').pipe(withGit(runGit), Effect.result);

describe('checkPushTarget', () => {
  it.effect('refuses a tag object in place of a commit', () =>
    Effect.gen(function* () {
      const { repository, oldBase, oldHead } = makeRebase();

      repository.runGit(['tag', '--annotate', '--message=release', 'release', oldHead]);
      const tag = repository.runGit(['rev-parse', 'release']).trim();

      expect(yield* refuse(pushOf(tag, oldBase), repository.runGit)).toEqual(
        Result.fail(
          new PublishInputError({
            message: `plan.push names ${tag}, which is a tag object; name the commit itself`,
          }),
        ),
      );
    }),
  );

  it.effect('refuses a commit that the repository lacks', () =>
    Effect.gen(function* () {
      const { repository, oldBase } = makeRebase();

      expect(yield* refuse(pushOf(missingCommit, oldBase), repository.runGit)).toEqual(
        Result.fail(
          new PublishInputError({
            message: `plan.push names ${missingCommit}, which is no commit in this repository`,
          }),
        ),
      );
    }),
  );

  it.effect('refuses a lease that the repository lacks, and names where it comes from', () =>
    Effect.gen(function* () {
      const { repository, oldHead } = makeRebase();

      expect(yield* refuse(pushOf(oldHead, missingCommit), repository.runGit)).toEqual(
        Result.fail(
          new PublishInputError({
            message: `this repository lacks ${missingCommit}, the head in the read; fetch it first`,
          }),
        ),
      );
    }),
  );

  it.effect('refuses a URL that git rewrites', () =>
    Effect.gen(function* () {
      const { repository, oldBase, oldHead } = makeRebase();

      repository.runGit(['config', 'url.https://example.test/.insteadOf', 'https://github.com/']);

      const result = yield* checkPushTarget(pushOf(oldHead, oldBase), 'planned', 'the read').pipe(
        withGit(repository.runGit),
      );

      expect(result.problems).toEqual([
        {
          kind: 'refused',
          text:
            'git rewrites the URL https://github.com/sQVe/fyr by url.https://example.test/.insteadof, ' +
            'so the push could reach another repository',
        },
      ]);
    }),
  );

  it.effect('tells a fast-forward and a force-push apart by the lease', () =>
    Effect.gen(function* () {
      const { repository, oldBase, oldHead, newBase } = makeRebase();
      const fastForward = pushOf(oldHead, oldBase);
      const forcePush = pushOf(newBase, oldHead);

      const results = yield* Effect.all([
        checkPushTarget(fastForward, 'planned', 'the read'),
        checkPushTarget(forcePush, 'already', 'the read'),
      ]).pipe(withGit(repository.runGit));

      expect(results).toEqual([
        {
          checked: { kind: 'push', state: 'planned', push: fastForward, isForcePush: false },
          problems: [],
        },
        {
          checked: { kind: 'push', state: 'already', push: forcePush, isForcePush: true },
          problems: [],
        },
      ]);
    }),
  );
});

describe('recheckPushTarget', () => {
  const lease = '1'.repeat(40);
  const sha = '2'.repeat(40);
  const planned = pushOf(sha, lease);

  const recheck = (remoteHead: string, rules = '') =>
    recheckPushTarget(planned, 'the read').pipe(
      withGit((gitArguments) =>
        gitArguments[0] === 'config' ? rules : `${remoteHead}\trefs/heads/feat/read\n`,
      ),
    );

  it.effect('says that the push is planned while the branch is at the lease', () =>
    Effect.gen(function* () {
      expect(yield* recheck(lease)).toBe('planned');
    }),
  );

  it.effect('says that the push is in place when the branch is at its commit', () =>
    Effect.gen(function* () {
      expect(yield* recheck(sha)).toBe('already');
    }),
  );

  it.effect('reports a branch that moved elsewhere as drift', () =>
    Effect.gen(function* () {
      expect(yield* recheck(missingCommit)).toEqual({
        kind: 'drift',
        text: `the head is ${missingCommit}, and the read has ${lease}`,
      });
    }),
  );

  it.effect('refuses a URL that git rewrites, even while the branch is at the lease', () =>
    Effect.gen(function* () {
      const rules = 'url.https://example.test/.insteadof\nhttps://github.com/\0';

      expect(yield* recheck(lease, rules)).toEqual({
        kind: 'refused',
        text:
          'git rewrites the URL https://github.com/sQVe/fyr by url.https://example.test/.insteadof, ' +
          'so the push could reach another repository',
      });
    }),
  );
});
