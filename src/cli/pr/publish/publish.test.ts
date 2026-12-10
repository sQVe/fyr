import { readFileSync, writeFileSync } from 'node:fs';

import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { runCliEffect, unusedPaths, withCliServices } from '../../../../tests/cliHarness.ts';
import {
  asRead,
  digestOf,
  existingPullRequest,
  makePublishWorld,
  makeUpdate,
  runFyr,
  startGrant,
  writePublishPlan,
} from '../../../../tests/publishWorld.ts';
import type { PublishWorld } from '../../../../tests/publishWorld.ts';

const publish = ['pr', 'publish'];

const expectNoWrite = (world: PublishWorld, remoteHead: string | undefined): void => {
  expect(world.pushes).toEqual([]);
  expect(world.gitHub.writes).toEqual([]);
  expect(world.remoteHead()).toBe(remoteHead);
};

const runCliTestWithRepository = (publishArguments: string[]) =>
  runCliEffect([...publish, ...publishArguments], unusedPaths, {
    ghRepository: 'sQVe/other',
  }).pipe(withCliServices);

// Drops the remote from the saved parent output, and names its new digest in the plan.
const dropSavedRemote = (planPath: string, parentPath: string) => {
  const parentText = readFileSync(parentPath, 'utf8');
  const editedParent = parentText.replace(/"remote": ?"origin"/u, '"remote":null');
  const parentDigest = digestOf(parentText);
  const editedDigest = digestOf(editedParent);
  const planText = readFileSync(planPath, 'utf8').replace(parentDigest, editedDigest);

  writeFileSync(parentPath, editedParent);
  writeFileSync(planPath, planText);

  return { planPath, digest: digestOf(planText) };
};

const publishPreviewed = (world: PublishWorld, files: { planPath: string; digest: string }) =>
  runFyr(world, [...publish, files.planPath, '--sha256', files.digest]);

describe('fyr pr publish --dry-run', () => {
  it.effect('prints the push and the create with the digest, and writes nothing', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const { planPath, digest } = yield* writePublishPlan(world);

      const result = yield* runFyr(world, [...publish, planPath, '--dry-run']);

      expect(result).toEqual({
        exitCode: 0,
        stdout: [
          'Dry run: wrote nothing.',
          'Pull request: none yet',
          'Push: planned new-branch',
          `  git push --no-follow-tags --no-recurse-submodules --force-with-lease=refs/heads/feat/read: https://github.com/sQVe/fyr.git ${world.head}:refs/heads/feat/read`,
          'Create: planned ready sQVe:feat/read into main',
          '  Title: feat: read',
          '  Body:',
          '    Reads the thing.',
          '    ',
          `Digest: ${digest}`,
          'Result: previewed',
          '',
        ].join('\n'),
        stderr: '',
      });

      expect(world.pushes).toEqual([]);
      expect(world.gitHub.writes).toEqual([]);
      expect(world.remoteHead()).toBeUndefined();
    }),
  );

  it.effect('prints the push, the edit and the draft change of an open pull request', () =>
    Effect.gen(function* () {
      const { world, planPath, digest } = yield* makeUpdate;

      const result = yield* runFyr(world, [...publish, planPath, '--dry-run']);

      expect(result.stdout).toBe(
        [
          'Dry run: wrote nothing.',
          'Pull request: https://github.com/sQVe/fyr/pull/30',
          'Push: planned fast-forward',
          `  git push --no-follow-tags --no-recurse-submodules --force-with-lease=refs/heads/feat/read:${world.earlier} https://github.com/sQVe/fyr.git ${world.head}:refs/heads/feat/read`,
          'Edit: planned title body #30',
          '  Title: feat: read all',
          '  Body:',
          '    New body.',
          '    ',
          'Ready: planned #30',
          `Digest: ${digest}`,
          'Result: previewed',
          '',
        ].join('\n'),
      );

      expect(world.pushes).toEqual([]);
      expect(world.gitHub.writes).toEqual([]);
    }),
  );

  it.effect('plans no write for what the pull request already holds', () =>
    Effect.gen(function* () {
      const pullRequest = existingPullRequest();
      const world = makePublishWorld([pullRequest]);

      world.pushToRemote(world.head);

      const { planPath, digest } = yield* writePublishPlan(world, {
        lease: world.head,
        pullRequest: asRead(pullRequest),
        title: pullRequest.title,
        body: pullRequest.body,
        draft: pullRequest.isDraft,
      });

      const result = yield* runFyr(world, [...publish, planPath, '--dry-run']);

      expect(result.stdout).toBe(
        [
          'Dry run: wrote nothing.',
          'Pull request: https://github.com/sQVe/fyr/pull/30',
          `Digest: ${digest}`,
          'Result: previewed',
          '',
        ].join('\n'),
      );
    }),
  );
});

describe('fyr pr publish --sha256 refusals', () => {
  it.effect('refuses a plan whose file changed since its preview', () =>
    Effect.gen(function* () {
      const { world, planPath, digest } = yield* makeUpdate;

      writeFileSync(planPath, '{}');

      const result = yield* publishPreviewed(world, { planPath, digest });

      expect(result.exitCode).toBe(2);
      expect(result.stdout).toBe('Result: could-not-run\n');
      expect(result.stderr).toContain('preview the plan again');
      expectNoWrite(world, world.earlier);
    }),
  );

  it.effect('refuses a parent output whose file changed since the plan named it', () =>
    Effect.gen(function* () {
      const { world, planPath, parentPath, digest } = yield* makeUpdate;

      writeFileSync(parentPath, '{}');

      const result = yield* publishPreviewed(world, { planPath, digest });

      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain(`the parent output ${parentPath} has the digest`);
      expectNoWrite(world, world.earlier);
    }),
  );

  it.effect.each<[string, (world: PublishWorld) => void, string]>([
    [
      'the live parent digest changed',
      (world) => {
        world.git(['remote', 'add', 'fork', 'https://github.com/sQVe/other.git']);
        world.git(['config', 'branch.feat/read.pushRemote', 'fork']);
      },
      'Drift: the parent, a stack or the remote changed since the checked output; check again',
    ],
    [
      'the title changed',
      (world) => {
        world.gitHub.pullRequests[0]!.title = 'feat: theirs';
      },
      'Drift: the title of #30 changed since the read',
    ],
    [
      'the body changed',
      (world) => {
        world.gitHub.pullRequests[0]!.body = 'Their body.';
      },
      'Drift: the body of #30 changed since the read',
    ],
    [
      'the pull request closed',
      (world) => {
        world.gitHub.pullRequests = [];
      },
      'Drift: #30 is no longer an open pull request of sQVe/fyr:feat/read',
    ],
    [
      'the remote branch moved',
      (world) => {
        world.moveRemoteBranch();
      },
      'Drift: the head is',
    ],
  ])('refuses with drift and no write when %s', ([_name, change, problem]) =>
    Effect.gen(function* () {
      const { world, planPath, digest } = yield* makeUpdate;

      change(world);

      const remoteHead = world.remoteHead();
      const result = yield* publishPreviewed(world, { planPath, digest });

      expect(result.exitCode).toBe(1);
      expect(result.stdout).toContain(problem);
      expect(result.stdout).toContain('Result: drift\n');
      expectNoWrite(world, remoteHead);
    }),
  );

  it.effect('refuses a draft status that changed when the plan changes none', () =>
    Effect.gen(function* () {
      const pullRequest = existingPullRequest();
      const world = makePublishWorld([pullRequest]);

      world.pushToRemote(world.head);

      const files = yield* writePublishPlan(world, {
        lease: world.head,
        pullRequest: asRead(pullRequest),
        draft: true,
      });

      pullRequest.isDraft = false;

      const result = yield* publishPreviewed(world, files);

      expect(result.stdout).toBe(
        'Drift: the draft status of #30 changed since the read\nResult: drift\n',
      );

      expectNoWrite(world, world.head);
    }),
  );

  it.effect('refuses a pull request that opened for the branch since the read', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.gitHub.pullRequests.push(existingPullRequest({ title: 'feat: theirs' }));

      const result = yield* publishPreviewed(world, files);

      expect(result.stdout).toBe(
        'Drift: #30 opened for sQVe/fyr:feat/read since the read\nResult: drift\n',
      );

      expectNoWrite(world, undefined);
    }),
  );

  it.effect.each<[string, Record<string, unknown>, string]>([
    [
      'another head branch',
      { branch: 'feat/other' },
      'Drift: the parent output is for the head feat/read, and the plan has feat/other',
    ],
    [
      'another base branch',
      { base: 'next' },
      'Drift: the parent output is for the base main, and the plan has next',
    ],
    [
      'a pull request that the plan lacks',
      {},
      'Drift: the parent output names #30, and the plan names no pull request',
    ],
  ])('refuses a parent output for %s', ([name, changes, problem]) =>
    Effect.gen(function* () {
      const hasPullRequest = name === 'a pull request that the plan lacks';
      const open = hasPullRequest ? [existingPullRequest()] : [];
      const world = makePublishWorld(open);
      const files = yield* writePublishPlan(world, changes);

      const result = yield* publishPreviewed(world, files);

      expect(result.stdout).toBe(`${problem}\nResult: drift\n`);
      expectNoWrite(world, undefined);
    }),
  );

  it.effect('refuses a parent output that has a problem', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();

      world.git(['remote', 'set-url', 'origin', '/nowhere/fyr.git']);

      const files = yield* writePublishPlan(world);
      const result = yield* publishPreviewed(world, files);

      expect(result.stdout).toContain('Drift: the parent output has a problem: feat/read pushes');
      expectNoWrite(world, undefined);
    }),
  );

  it.effect('says why when a parent output names no remote and no problem', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const { planPath, parentPath } = yield* writePublishPlan(world);
      const edited = dropSavedRemote(planPath, parentPath);

      const result = yield* publishPreviewed(world, edited);

      expect(result.stdout).toBe(
        'Refused: the parent output names no push remote\nResult: refused\n',
      );

      expectNoWrite(world, undefined);
    }),
  );

  it.effect('refuses a remote with more than one push URL', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const url = 'https://github.com/sQVe/fyr.git';

      world.git(['remote', 'set-url', '--add', '--push', 'origin', url]);
      world.git(['remote', 'set-url', '--add', '--push', 'origin', url]);

      const files = yield* writePublishPlan(world);
      const result = yield* publishPreviewed(world, files);

      expect(result.stdout).toBe(
        'Refused: the remote origin has 2 push URLs, and publish needs exactly one\n' +
          'Result: refused\n',
      );

      expectNoWrite(world, undefined);
    }),
  );

  it.effect('refuses a remote that is gone, with no push URL', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.git(['remote', 'remove', 'origin']);

      const result = yield* publishPreviewed(world, files);

      expect(result.stdout).toBe(
        'Refused: the remote origin has 0 push URLs, and publish needs exactly one\n' +
          'Result: refused\n',
      );
    }),
  );
});

describe('fyr pr publish arguments', () => {
  const digest = 'd'.repeat(64);

  it.effect.each<[string[], string]>([
    [['--dry-run'], 'pr publish needs a plan file'],
    [['plan.json'], 'pr publish needs --dry-run or --sha256 <digest>'],
    [['plan.json', 'more', '--dry-run'], "unexpected argument 'more' for pr publish"],
    [
      ['plan.json', '--dry-run', '--sha256', digest],
      'pr publish takes --dry-run or --sha256, not both',
    ],
    [['plan.json', '--dry-run', '--token', ''], '--token needs a value'],
    [['plan.json', '--dry-run', '--token'], '--token needs a value'],
  ])('rejects %s', ([publishArguments, problem]) =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const result = yield* runFyr(world, [...publish, ...publishArguments]);

      expect(result.exitCode).toBe(2);
      expect(result.stdout).toBe('Result: could-not-run\n');
      expect(result.stderr).toContain(`fyr: ${problem}\n`);
    }),
  );

  it.effect('cannot run when GH_REPO names the repository', () =>
    Effect.gen(function* () {
      const result = yield* runCliTestWithRepository(['plan.json', '--dry-run']);

      expect(result).toEqual({
        exitCode: 2,
        stdout: 'Result: could-not-run\n',
        stderr:
          'fyr: pr publish reads the local repository, so it cannot run when GH_REPO is set\n',
      });
    }),
  );

  it.effect.each<[string, Record<string, unknown>, string]>([
    ['a short head', { head: 'abc1234' }, 'plan.head is not a full commit SHA'],
    ['a title with a line break', { title: 'a\nb' }, 'plan.title is not one line'],
    ['an option as branch', { branch: '--all' }, 'plan.branch starts with -'],
    ['an unknown key', { mode: 'fast' }, 'plan has the unknown key mode'],
    ['another version', { version: 2 }, 'plan has the version 2'],
  ])('cannot run a plan with %s', ([_name, changes, problem]) =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const { planPath } = yield* writePublishPlan(world, changes);
      const result = yield* runFyr(world, [...publish, planPath, '--dry-run']);

      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain(problem);
      expectNoWrite(world, undefined);
    }),
  );
});

const afterExpiry = 91 * 60 * 1000;

const expectNeedsApproval = (
  prepare: (world: PublishWorld) => Effect.Effect<string>,
  problem: string,
) =>
  Effect.gen(function* () {
    const { world, planPath, digest } = yield* makeUpdate;
    const token = yield* prepare(world);

    const preview = yield* runFyr(world, [...publish, planPath, '--token', token, '--dry-run']);

    const sent = yield* runFyr(world, [...publish, planPath, '--token', token, '--sha256', digest]);

    for (const result of [preview, sent]) {
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe(`Needs approval: ${problem}\nResult: needs-approval\n`);
    }

    expectNoWrite(world, world.earlier);
  });

describe('fyr pr publish --token', () => {
  it.effect('previews the writes that an active grant of the branch covers', () =>
    Effect.gen(function* () {
      const { world, planPath } = yield* makeUpdate;
      const token = yield* startGrant(world);

      const result = yield* runFyr(world, [...publish, planPath, '--token', token, '--dry-run']);

      expect(result.stdout).toContain('Result: previewed\n');
      expect(result.exitCode).toBe(0);
    }),
  );

  it.effect('needs approval without a grant', () =>
    expectNeedsApproval(
      () => Effect.succeed('ab'.repeat(16)),
      'feat/read has no grant in this clone',
    ),
  );

  it.effect('needs approval with a wrong token', () =>
    expectNeedsApproval(
      (world) => Effect.as(startGrant(world), 'ab'.repeat(16)),
      'the token does not match the grant of feat/read',
    ),
  );

  it.effect('needs approval after the grant expired', () =>
    expectNeedsApproval(
      (world) =>
        Effect.tap(startGrant(world), () =>
          Effect.sync(() => {
            world.time += afterExpiry;
          }),
        ),
      'the grant of feat/read expired at 2026-12-10T11:30:00.000Z',
    ),
  );

  it.effect('needs approval for a pull request by another user', () =>
    expectNeedsApproval(
      (world) =>
        Effect.tap(startGrant(world), () =>
          Effect.sync(() => {
            world.gitHub.pullRequests[0]!.author = 'octocat';
          }),
        ),
      '#30 is by octocat, and a grant covers only the pull requests of sQVe',
    ),
  );

  it.effect('needs approval for a head in another repository', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();

      world.git(['remote', 'set-url', 'origin', 'https://github.com/octocat/fyr.git']);

      const { planPath, digest } = yield* writePublishPlan(world);
      const token = yield* startGrant(world);

      const result = yield* runFyr(world, [
        ...publish,
        planPath,
        '--token',
        token,
        '--sha256',
        digest,
      ]);

      expect(result.stdout).toBe(
        'Needs approval: the head is in octocat/fyr, and a grant covers a branch of sQVe/fyr\n' +
          'Result: needs-approval\n',
      );

      expectNoWrite(world, undefined);
    }),
  );

  it.effect('reports drift over a missing grant', () =>
    Effect.gen(function* () {
      const { world, planPath, digest } = yield* makeUpdate;

      world.gitHub.pullRequests[0]!.title = 'feat: theirs';

      const result = yield* runFyr(world, [
        ...publish,
        planPath,
        '--token',
        'ab'.repeat(16),
        '--sha256',
        digest,
      ]);

      expect(result.stdout).toContain('Result: drift\n');
    }),
  );

  it.effect('stops before the next write when the grant ends after the push', () =>
    Effect.gen(function* () {
      const { world, planPath, digest } = yield* makeUpdate;
      const token = yield* startGrant(world);

      world.afterPush = () => {
        world.time += afterExpiry;
      };

      const result = yield* runFyr(world, [
        ...publish,
        planPath,
        '--token',
        token,
        '--sha256',
        digest,
      ]);

      expect(result.stdout).toBe(
        [
          'Push: landed fast-forward',
          'Edit: not sent title body #30',
          'Ready: not sent #30',
          'Stopped: the grant of feat/read expired at 2026-12-10T11:30:00.000Z',
          'Result: needs-approval',
          '',
        ].join('\n'),
      );

      expect(result.exitCode).toBe(1);
      expect(world.gitHub.writes).toEqual([]);
    }),
  );
});

const writeNames = (world: PublishWorld): string[] =>
  world.gitHub.writes.map((ghArguments) =>
    ghArguments[0] === 'pr' ? ghArguments.slice(0, 2).join(' ') : 'edit',
  );

describe('fyr pr publish --sha256 writes', () => {
  it.effect('pushes the branch, creates the pull request and prints its URL', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world, { draft: true });

      const result = yield* publishPreviewed(world, files);

      expect(result).toEqual({
        exitCode: 0,
        stdout: [
          'Push: landed new-branch',
          'Create: landed draft sQVe:feat/read into main',
          'Pull request: https://github.com/sQVe/fyr/pull/30',
          'Result: done',
          '',
        ].join('\n'),
        stderr: '',
      });

      expect(world.remoteHead()).toBe(world.head);
      expect(world.gitHub.createdBodies).toEqual(['Reads the thing.\n']);

      expect(world.gitHub.writes).toEqual([
        [
          'pr',
          'create',
          '--repo',
          'https://github.com/sQVe/fyr',
          '--title',
          'feat: read',
          '--base',
          'main',
          '--head',
          'sQVe:feat/read',
          '--body-file',
          expect.any(String),
          '--draft',
        ],
      ]);
    }),
  );

  it.effect('pushes, then edits the title and body, then marks the pull request ready', () =>
    Effect.gen(function* () {
      const { world, planPath, digest } = yield* makeUpdate;
      const order: string[] = [];

      world.afterPush = () => {
        order.push('push');
      };

      world.gitHub.afterWrite = (kind) => {
        order.push(kind);
      };

      const result = yield* publishPreviewed(world, { planPath, digest });

      expect(result.stdout).toBe(
        [
          'Push: landed fast-forward',
          'Edit: landed title body #30',
          'Ready: landed #30',
          'Pull request: https://github.com/sQVe/fyr/pull/30',
          'Result: done',
          '',
        ].join('\n'),
      );

      expect(order).toEqual(['push', 'edit', 'ready']);

      expect(world.gitHub.pullRequests[0]).toMatchObject({
        title: 'feat: read all',
        body: 'New body.\n',
        isDraft: false,
      });
    }),
  );

  it.effect('sends only a body that changed, and turns a ready pull request into a draft', () =>
    Effect.gen(function* () {
      const pullRequest = existingPullRequest({ isDraft: false });
      const world = makePublishWorld([pullRequest]);

      world.pushToRemote(world.head);

      const files = yield* writePublishPlan(world, {
        lease: world.head,
        pullRequest: asRead(pullRequest),
        title: pullRequest.title,
        body: 'New body.\n',
        draft: true,
      });

      const result = yield* publishPreviewed(world, files);

      expect(result.stdout).toContain('Edit: landed body #30\nDraft: landed #30\n');
      expect(world.pushes).toEqual([]);
      expect(writeNames(world)).toEqual(['edit', 'pr ready']);
      expect(world.gitHub.writes[0]?.some((argument) => argument.startsWith('title='))).toBe(false);
      expect(world.gitHub.pullRequests[0]?.isDraft).toBe(true);
    }),
  );

  it.effect.each(['edit', 'ready'] as const)(
    'reads a failed %s back as not sent, and a retry sends only what did not land',
    (kind) =>
      Effect.gen(function* () {
        const { world, planPath, digest } = yield* makeUpdate;

        world.gitHub.failing = { kind, isApplied: false };

        const failed = yield* publishPreviewed(world, { planPath, digest });
        const sentBefore = world.gitHub.writes.length;
        const retried = yield* publishPreviewed(world, { planPath, digest });

        expect(failed.exitCode).toBe(1);
        expect(failed.stdout).toContain('Result: failed-call\n');
        expect(retried.stdout).toContain('Push: already fast-forward\n');
        expect(retried.stdout).toContain('Result: done\n');
        expect(world.pushes).toHaveLength(1);

        const resent = writeNames(world).slice(sentBefore);
        const missing = kind === 'edit' ? ['edit', 'pr ready'] : ['pr ready'];

        expect(resent).toEqual(missing);
      }),
  );

  it.effect('sends nothing after a failed push, and a retry sends it', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.isPushFailing = true;

      const failed = yield* publishPreviewed(world, files);

      expect(failed.stdout).toContain('Push: not sent new-branch\nCreate: not sent');
      expect(failed.stdout).toContain('Result: failed-call\n');
      expect(world.gitHub.writes).toEqual([]);

      const retried = yield* publishPreviewed(world, files);

      expect(retried.stdout).toContain('Result: done\n');
      expect(writeNames(world)).toEqual(['pr create']);
    }),
  );

  it.effect('finds a create whose answer was lost, and does not send it again', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.gitHub.failing = { kind: 'create', isApplied: true };

      const result = yield* publishPreviewed(world, files);
      const retried = yield* publishPreviewed(world, files);

      expect(result.stdout).toContain('Create: landed ready');
      expect(result.stdout).toContain('Pull request: https://github.com/sQVe/fyr/pull/30\n');
      expect(result.stdout).toContain('Result: done\n');
      expect(retried.stdout).toContain('Create: already ready');
      expect(retried.stdout).toContain('Result: done\n');
      expect(writeNames(world)).toEqual(['pr create']);
    }),
  );

  it.effect('leaves a failed create that GitHub does not show as unknown', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.gitHub.failing = { kind: 'create', isApplied: false };

      const result = yield* publishPreviewed(world, files);

      expect(result.exitCode).toBe(5);
      expect(result.stdout).toContain('Create: unknown ready');
      expect(result.stdout).toContain('Result: unknown\n');
      expect(writeNames(world)).toEqual(['pr create']);
    }),
  );

  it.effect('stops before an edit when the title changed after the push', () =>
    Effect.gen(function* () {
      const { world, planPath, digest } = yield* makeUpdate;

      world.afterPush = () => {
        world.gitHub.pullRequests[0]!.title = 'feat: theirs';
      };

      const result = yield* publishPreviewed(world, { planPath, digest });

      expect(result.stdout).toContain('Stopped: the title of #30 changed since the read\n');
      expect(result.stdout).toContain('Result: drift\n');
      expect(world.gitHub.writes).toEqual([]);
    }),
  );

  it.effect('reports a push that the remote does not show as unknown', () =>
    Effect.gen(function* () {
      const { world, planPath, digest } = yield* makeUpdate;

      world.afterPush = () => {
        world.moveRemoteBranch();
      };

      const result = yield* publishPreviewed(world, { planPath, digest });

      expect(result.exitCode).toBe(5);
      expect(result.stdout).toContain('Push: unknown fast-forward');
      expect(world.gitHub.writes).toEqual([]);
    }),
  );

  it.effect('stops before the draft change when the branch moved after the edit', () =>
    Effect.gen(function* () {
      const { world, planPath, digest } = yield* makeUpdate;

      world.gitHub.afterWrite = () => {
        world.moveRemoteBranch();
      };

      const result = yield* publishPreviewed(world, { planPath, digest });

      expect(result.stdout).toContain('Edit: landed title body #30\nReady: not sent #30\n');
      expect(result.stdout).toContain('Result: drift\n');
      expect(writeNames(world)).toEqual(['edit']);
    }),
  );

  it.effect('reports a write that its read back does not show as unknown', () =>
    Effect.gen(function* () {
      const { world, planPath, digest } = yield* makeUpdate;

      world.gitHub.afterWrite = (kind) => {
        if (kind === 'edit') {
          world.gitHub.pullRequests[0]!.title = 'feat: theirs';
        }
      };

      const result = yield* publishPreviewed(world, { planPath, digest });

      expect(result.stdout).toContain('Edit: unknown title body #30\nReady: not sent #30\n');
      expect(result.stdout).toContain('Result: unknown\n');
      expect(writeNames(world)).toEqual(['edit']);
    }),
  );
});
