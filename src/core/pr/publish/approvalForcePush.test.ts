import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import {
  describeResult,
  expectNoWrite,
  makePublishWorld,
  previewInWorld,
  publishInWorld,
  startGrant,
  writeNames,
  writePublishPlan,
} from '../../../../tests/publishWorld.ts';
import type { PublishWorld } from '../../../../tests/publishWorld.ts';
import { findResultTag } from '../../publish/publish.ts';

const ownerEmail = 'fyr@example.invalid';

const theirAuthor = 'Octocat <octocat@example.invalid>';

const needsApproval = (text: string) => ({
  outcome: 'stopped',
  problems: [{ kind: 'needs-approval', text }],
});

const dropsTheirs = (commit: string) =>
  `the force push drops ${commit} by octocat@example.invalid, and a grant covers a force push ` +
  `only over commits by ${ownerEmail}`;

// A commit beside the head to publish, so that a push of the head over it drops it.
const commitBeside = (
  world: PublishWorld,
  options: string[] = [],
  parent = world.earlier,
): string => {
  world.git(['switch', '--quiet', '--detach', parent]);
  world.git(['commit', '--quiet', '--allow-empty', '-m', 'beside', ...options]);

  const commit = world.git(['rev-parse', 'HEAD']).trim();

  world.git(['switch', '--quiet', 'feat/read']);

  return commit;
};

// A world whose remote branch holds a commit that the push drops, with a plan that has it as its
// lease.
const makeForcePush = (options: string[] = []) =>
  Effect.gen(function* () {
    const world = makePublishWorld();

    world.git(['config', 'user.email', ownerEmail]);

    const dropped = commitBeside(world, options);

    world.pushToRemote(dropped);

    const files = yield* writePublishPlan(world, { lease: dropped });

    return { world, dropped, files };
  });

const makeForcePushOverTheirs = makeForcePush([`--author=${theirAuthor}`]);

describe('a force push under a grant', () => {
  it.effect('needs approval to drop a commit by another author, and writes nothing', () =>
    Effect.gen(function* () {
      const { world, dropped, files } = yield* makeForcePushOverTheirs;
      const token = yield* startGrant(world);

      const previewed = yield* previewInWorld(world, files, token);
      const sent = yield* publishInWorld(world, files, token);

      expect(previewed).toEqual(needsApproval(dropsTheirs(dropped)));
      expect(sent).toEqual(needsApproval(dropsTheirs(dropped)));
      expectNoWrite(world, dropped);
    }),
  );

  it.effect('names each commit by another author that the force push drops', () =>
    Effect.gen(function* () {
      const { world, dropped } = yield* makeForcePushOverTheirs;
      const token = yield* startGrant(world);
      const own = commitBeside(world, [], dropped);
      const latest = commitBeside(world, ['--author=Hubot <hubot@example.invalid>'], own);

      world.pushToRemote(latest);

      const files = yield* writePublishPlan(world, { lease: latest });

      expect(yield* publishInWorld(world, files, token)).toEqual(
        needsApproval(
          `the force push drops ${latest} by hubot@example.invalid, ${dropped} by ` +
            `octocat@example.invalid, and a grant covers a force push only over commits by ` +
            ownerEmail,
        ),
      );

      expectNoWrite(world, latest);
    }),
  );

  it.effect('reads the author of the dropped commit itself, whatever replaces it', () =>
    Effect.gen(function* () {
      const { world, dropped, files } = yield* makeForcePushOverTheirs;
      const token = yield* startGrant(world);

      world.git(['replace', dropped, commitBeside(world)]);

      expect(yield* publishInWorld(world, files, token)).toEqual(
        needsApproval(dropsTheirs(dropped)),
      );

      expectNoWrite(world, dropped);
    }),
  );

  it.effect('needs approval when git has no user.email to compare with', () =>
    Effect.gen(function* () {
      const { world, dropped, files } = yield* makeForcePush();
      const token = yield* startGrant(world);

      world.git(['config', '--unset', 'user.email']);

      expect(yield* publishInWorld(world, files, token)).toEqual(
        needsApproval(
          'git config user.email is unset or empty, so no commit that the force push drops is known to be ' +
            'yours',
        ),
      );

      expectNoWrite(world, dropped);
    }),
  );

  it.effect(
    'needs approval when user.email is empty, also for a commit without an author email',
    () =>
      Effect.gen(function* () {
        const { world, dropped, files } = yield* makeForcePush(['--author=Octocat <>']);
        const token = yield* startGrant(world);

        world.git(['config', 'user.email', '']);

        expect(yield* publishInWorld(world, files, token)).toEqual(
          needsApproval(
            'git config user.email is unset or empty, so no commit that the force push drops is ' +
              'known to be yours',
          ),
        );

        expectNoWrite(world, dropped);
      }),
  );

  it.effect('names a dropped commit that has no author email', () =>
    Effect.gen(function* () {
      const { world, dropped, files } = yield* makeForcePush(['--author=Octocat <>']);
      const token = yield* startGrant(world);

      expect(yield* publishInWorld(world, files, token)).toEqual(
        needsApproval(
          `the force push drops ${dropped} by an author without an email, and a grant covers a ` +
            `force push only over commits by ${ownerEmail}`,
        ),
      );

      expectNoWrite(world, dropped);
    }),
  );

  it.effect('needs approval in a shallow clone, which can hide a commit by another author', () =>
    Effect.gen(function* () {
      const { world, dropped } = yield* makeForcePushOverTheirs;
      const token = yield* startGrant(world);
      const own = commitBeside(world, [], dropped);

      world.pushToRemote(own);

      const files = yield* writePublishPlan(world, { lease: own });
      const gitFolder = world.git(['rev-parse', '--absolute-git-dir']).trim();

      writeFileSync(join(gitFolder, 'shallow'), `${own}\n`);

      expect(yield* publishInWorld(world, files, token)).toEqual(
        needsApproval(
          'the clone is shallow, so it can hide commits by other authors that the force push drops',
        ),
      );

      expectNoWrite(world, own);
    }),
  );

  it.effect('checks the authors again when the branch gains their commit before the push', () =>
    Effect.gen(function* () {
      const { world, dropped, files } = yield* makeForcePushOverTheirs;
      const token = yield* startGrant(world);
      const { runGit } = world;
      let remoteReads = 0;

      // The preflight finds the push in place, so it has nothing to approve.
      world.pushToRemote(world.head);

      world.runGit = (gitArguments, environment) => {
        if (gitArguments.includes('ls-remote')) {
          remoteReads += 1;

          // The second read is the recheck of the push.
          if (remoteReads === 2) {
            world.pushToRemote(dropped);
          }
        }

        return runGit(gitArguments, environment);
      };

      const result = yield* publishInWorld(world, files, token);

      expect(describeResult(result)).toBe(
        [
          'Push: not sent force-push',
          'Create: not sent ready sQVe:feat/read into main',
          `Stopped: ${dropsTheirs(dropped)}`,
          '',
        ].join('\n'),
      );

      expect(findResultTag(result)).toBe('needs-approval');
      expectNoWrite(world, dropped);
    }),
  );

  it.effect('asks nothing for a force push that is in place already', () =>
    Effect.gen(function* () {
      const { world, files } = yield* makeForcePushOverTheirs;
      const token = yield* startGrant(world);

      world.pushToRemote(world.head);

      const result = yield* publishInWorld(world, files, token);

      expect(findResultTag(result)).toBe('done');
      expect(world.pushes).toEqual([]);
      expect(writeNames(world)).toEqual(['pr create']);
    }),
  );

  it.effect('sends a force push over only commits by the author in user.email', () =>
    Effect.gen(function* () {
      const { world, files } = yield* makeForcePush();
      const token = yield* startGrant(world);

      const result = yield* publishInWorld(world, files, token);

      expect(findResultTag(result)).toBe('done');
      expect(world.remoteHead()).toBe(world.head);
    }),
  );
});

describe('a force push without a token', () => {
  it.effect('drops a commit by another author', () =>
    Effect.gen(function* () {
      const { world, files } = yield* makeForcePushOverTheirs;

      const result = yield* publishInWorld(world, files);

      expect(findResultTag(result)).toBe('done');
      expect(world.remoteHead()).toBe(world.head);
    }),
  );
});
