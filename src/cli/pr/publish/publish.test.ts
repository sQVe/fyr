import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { runCliEffect, unusedPaths, withCliServices } from '../../../../tests/cliHarness.ts';
import {
  asRead,
  digestOf,
  editSavedParent,
  existingPullRequest,
  expectNoWrite,
  makePublishWorld,
  makeUpdate,
  publishPreviewed,
  runFyr,
  startGrant,
  writeNames,
  writePublishPlan,
} from '../../../../tests/publishWorld.ts';
import type { PlanFiles, PublishWorld } from '../../../../tests/publishWorld.ts';
import { GhCommandError } from '../../../core/pr/gh/gh.ts';
import { CommandFailureError } from '../../../core/process.ts';

const publish = ['pr', 'publish'];

const runCliTestWithRepository = (publishArguments: string[], ghRepository: string) =>
  runCliEffect([...publish, ...publishArguments], unusedPaths, { ghRepository }).pipe(
    withCliServices,
  );

const preview = (world: PublishWorld, { planPath }: PlanFiles) =>
  runFyr(world, [...publish, planPath, '--dry-run']);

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
          'Repository: sQVe/fyr',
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
          'Repository: sQVe/fyr',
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
          'Repository: sQVe/fyr',
          'Pull request: https://github.com/sQVe/fyr/pull/30',
          `Digest: ${digest}`,
          'Result: previewed',
          '',
        ].join('\n'),
      );
    }),
  );

  it.effect('previews a changed title without the body, with control characters escaped', () =>
    Effect.gen(function* () {
      const pullRequest = existingPullRequest();
      const world = makePublishWorld([pullRequest]);

      world.pushToRemote(world.head);

      const files = yield* writePublishPlan(world, {
        lease: world.head,
        pullRequest: asRead(pullRequest),
        title: 'feat: \u001bred',
        body: pullRequest.body,
        draft: true,
      });

      const result = yield* preview(world, files);

      expect(result.stdout).toContain(
        'Edit: planned title #30\n  Title: feat: \\u001bred\nDigest:',
      );
    }),
  );

  it.effect('names no pull request in a preview after another run created one', () =>
    Effect.gen(function* () {
      const created = makePublishWorld();
      const createdFiles = yield* writePublishPlan(created);
      const fresh = makePublishWorld();
      const freshFiles = yield* writePublishPlan(fresh);

      const sent = yield* publishPreviewed(created, createdFiles);
      const result = yield* preview(fresh, freshFiles);

      expect(sent.stdout).toContain('Pull request: https://github.com/sQVe/fyr/pull/30\n');
      expect(result.stdout).toContain('Pull request: none yet\n');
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

  it.effect('refuses a pull request that opened for the branch since the read', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.gitHub.pullRequests.push(existingPullRequest({ title: 'feat: theirs' }));

      const result = yield* publishPreviewed(world, files);

      expect(result).toEqual({
        exitCode: 1,
        stdout: 'Drift: #30 opened for sQVe/fyr:feat/read since the read\nResult: drift\n',
        stderr: 'fyr: pr publish wrote nothing\n',
      });

      expectNoWrite(world, undefined);
    }),
  );
});

const pushUrlWithToken = 'https://x-access-token:abc123@github.com/sQVe/fyr.git';

describe('fyr pr publish credentials', () => {
  it.effect('previews a push URL without its user, and keeps an e-mail address of the body', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const { runGit } = world;
      const sshUrl = 'alice@github.com:sQVe/fyr.git';

      world.git(['remote', 'set-url', 'origin', sshUrl]);

      // The remote of the test answers for its HTTPS URL.
      world.runGit = (gitArguments, environment) => {
        const local = gitArguments.map((argument) =>
          argument === sshUrl ? 'https://github.com/sQVe/fyr.git' : argument,
        );

        return runGit(local, environment);
      };

      const files = yield* writePublishPlan(world, { body: 'Ask alice@example.com.\n' });

      const result = yield* preview(world, files);

      expect(result.stdout).toContain(` github.com:sQVe/fyr.git ${world.head}:refs/heads/`);
      expect(result.stdout).not.toContain('alice@github.com');
      expect(result.stdout).toContain('  Ask alice@example.com.\n');
    }),
  );

  it.effect('hides the user part of a URL in the message of a command that could not run', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);
      const { runGit } = world;

      world.runGit = (gitArguments, environment) => {
        if (gitArguments.includes('ls-remote')) {
          throw new CommandFailureError(`unable to access '${pushUrlWithToken}'`, 128);
        }

        return runGit(gitArguments, environment);
      };

      const result = yield* preview(world, files);

      expect(result).toEqual({
        exitCode: 2,
        stdout: 'Result: could-not-run\n',
        stderr: "fyr: pr publish stopped: unable to access 'https://github.com/sQVe/fyr.git'\n",
      });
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

  const secretUrl = 'https://alice:secret@example.test/';

  it.effect.each<[string, string[]]>([
    ['a digest', ['plan.json', '--sha256', secretUrl]],
    ['an extra argument', ['plan.json', secretUrl, '--dry-run']],
  ])('hides the user part of a URL that it rejects as %s', ([_name, publishArguments]) =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const result = yield* runFyr(world, [...publish, ...publishArguments]);

      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain('https://example.test/');
      expect(result.stderr).not.toContain('secret');
    }),
  );

  it.effect('cannot run when GH_REPO names the repository', () =>
    Effect.gen(function* () {
      const result = yield* runCliTestWithRepository(['plan.json', '--dry-run'], 'sQVe/other');

      expect(result).toEqual({
        exitCode: 2,
        stdout: 'Result: could-not-run\n',
        stderr:
          'fyr: pr publish reads the local repository, so it cannot run when GH_REPO is set\n',
      });
    }),
  );

  it.effect('runs when GH_REPO is empty', () =>
    Effect.gen(function* () {
      const result = yield* runCliTestWithRepository(['/nowhere/plan.json', '--dry-run'], '');

      expect(result.stderr).toContain('/nowhere/plan.json');
      expect(result.stderr).not.toContain('GH_REPO');
    }),
  );

  it.effect.each<[string, Record<string, unknown>, string]>([
    ['a short head', { head: 'abc1234' }, 'plan.head is not a full commit SHA'],
    ['a title with a line break', { title: 'a\nb' }, 'plan.title is not one line'],
    ['an option as branch', { branch: '--all' }, 'plan.branch starts with -'],
    ['an unknown key', { mode: 'fast' }, 'plan has the unknown key mode'],
    ['another version', { version: 2 }, 'plan has the version 2'],
    ['a blank branch', { branch: ' ' }, 'plan.branch is blank'],
    ['a repository without an owner', { repository: 'fyr' }, 'plan.repository is not owner/name'],
    [
      'a repository with a host',
      { repository: 'github.com/sQVe/fyr' },
      'plan.repository is not owner/name',
    ],
    ['a repository with a path', { repository: 'sQVe/fyr/pulls' }, 'plan.repository is not'],
    ['a blank title', { title: ' ' }, 'plan.title is blank'],
    ['a padded title', { title: 'a ' }, 'plan.title is not one line'],
    ['a NUL in the body', { body: 'a\0b' }, 'plan.body holds a NUL character'],
    ['a lone surrogate in the body', { body: '\ud800' }, 'plan.body holds a lone UTF-16 surrogate'],
    [
      'a relative parent path',
      { parent: { path: 'parent.json', sha256: 'a'.repeat(64) } },
      'plan.parent.path is not an absolute path',
    ],
    [
      'a pull request number of 0',
      { pullRequest: { number: 0, title: 'a', bodySha256: 'a'.repeat(64), isDraft: true } },
      'plan.pullRequest.number is not above 0',
    ],
    ['a head that is no commit', { head: 'f'.repeat(40) }, 'plan.head names'],
  ])('cannot run a plan with %s', ([_name, changes, problem]) =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world, changes);

      const result = yield* preview(world, files);

      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain(problem);
      expectNoWrite(world, undefined);
    }),
  );

  it.effect.each<[string, Record<string, unknown>]>([
    ['plan.branch', { branch: 'feat/bad branch' }],
    ['plan.base', { base: 'main..next' }],
    ['plan.branch', { branch: '@{-1}' }],
    ['plan.base', { base: '@{-1}' }],
  ])('cannot run with a %s that git refuses, and reads no remote: %j', ([field, changes]) =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world, changes);
      const { runGit } = world;
      const gitCalls: string[][] = [];

      world.gitHub.calls = [];

      world.runGit = (gitArguments, environment) => {
        gitCalls.push(gitArguments);

        return runGit(gitArguments, environment);
      };

      const result = yield* preview(world, files);

      const remoteReads = gitCalls.filter(
        (call) => call.includes('ls-remote') || call.includes('remote'),
      );

      expect(result).toEqual({
        exitCode: 2,
        stdout: 'Result: could-not-run\n',
        stderr: `fyr: pr publish stopped: ${field} is no branch name that git accepts\n`,
      });

      expect(remoteReads).toEqual([]);
      expect(world.gitHub.calls).toEqual([]);
    }),
  );

  it.effect('passes on what git says when it cannot judge a branch name', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);
      const { runGit } = world;

      world.runGit = (gitArguments, environment) => {
        if (gitArguments.includes('check-ref-format')) {
          throw new CommandFailureError('git could not read its config', 129);
        }

        return runGit(gitArguments, environment);
      };

      const result = yield* preview(world, files);

      expect(result.stderr).toBe('fyr: pr publish stopped: git could not read its config\n');
    }),
  );

  it.effect('cannot run with a parent output that is something else', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = editSavedParent(yield* writePublishPlan(world), () => '{}');

      const result = yield* preview(world, files);

      expect(result.stderr).toContain('the parent output is not what fyr pr parent --json prints');
      expect(result.exitCode).toBe(2);
    }),
  );

  it.effect('cannot publish while another process publishes the branch', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);
      const gitFolder = world.git(['rev-parse', '--path-format=absolute', '--git-common-dir']);
      const folder = join(gitFolder.trim(), 'fyr', 'pr-publish');

      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, `${digestOf('feat/read')}.lock`), '1');

      const result = yield* publishPreviewed(world, files);

      expect(result.stderr).toBe(
        'fyr: pr publish stopped: process 1 already publishes feat/read\n',
      );

      expectNoWrite(world, undefined);
    }),
  );
});

const afterExpiry = 91 * 60 * 1000;

describe('fyr pr publish --token', () => {
  it.effect('needs approval without a grant', () =>
    Effect.gen(function* () {
      const { world, planPath, digest } = yield* makeUpdate;
      const underToken = [...publish, planPath, '--token', 'ab'.repeat(16)];

      const previewed = yield* runFyr(world, [...underToken, '--dry-run']);
      const sent = yield* runFyr(world, [...underToken, '--sha256', digest]);

      for (const result of [previewed, sent]) {
        expect(result.exitCode).toBe(1);

        expect(result.stdout).toBe(
          'Needs approval: feat/read has no grant in this clone\nResult: needs-approval\n',
        );
      }

      expectNoWrite(world, world.earlier);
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

  it.effect('leaves a failed create that GitHub does not show as unknown', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.gitHub.failing = { kind: 'create', isApplied: false };

      const result = yield* publishPreviewed(world, files);

      expect(result.exitCode).toBe(5);
      expect(result.stdout).toContain('Create: unknown ready');
      expect(result.stdout).toContain('Stopped: the answer was lost\n');
      expect(result.stdout).toContain('Result: unknown\n');
      expect(writeNames(world)).toEqual(['pr create']);
    }),
  );
});

const commitInWorld = (world: PublishWorld, path: string, content: string): string => {
  const folder = world.git(['rev-parse', '--show-toplevel']).trim();
  const fullPath = join(folder, path);

  mkdirSync(join(fullPath, '..'), { recursive: true });
  writeFileSync(fullPath, content);
  world.git(['add', path]);
  world.git(['commit', '--quiet', '-m', `touch ${path}`]);

  return world.git(['rev-parse', 'HEAD']).trim();
};

describe('fyr pr publish verification file alerts', () => {
  it.effect('lists touched verification files in both dry-run preview and publish report', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();

      commitInWorld(world, 'stomme.toml', 'schema = 1\n');
      world.head = commitInWorld(world, '.github/workflows/ci.yml', 'name: CI\n');

      const files = yield* writePublishPlan(world);
      const previewed = yield* preview(world, files);

      expect(previewed.exitCode).toBe(0);

      expect(previewed.stdout).toContain(
        [
          'Pull request: none yet',
          'Verification file: .github/workflows/ci.yml',
          'Verification file: stomme.toml',
          'Push: planned new-branch',
        ].join('\n'),
      );

      const sent = yield* publishPreviewed(world, files);

      expect(sent.exitCode).toBe(0);

      expect(sent.stdout).toContain(
        [
          'Pull request: https://github.com/sQVe/fyr/pull/30',
          'Verification file: .github/workflows/ci.yml',
          'Verification file: stomme.toml',
          'Result: done',
        ].join('\n'),
      );
    }),
  );

  it.effect('compares with the base on GitHub when the local base is behind it', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const merged = commitInWorld(world, 'stomme.toml', 'schema = 1\n');

      world.gitHub.findBranchHead = (_repository, name) => (name === 'main' ? merged : undefined);
      world.head = commitInWorld(world, 'knip.json', '{}\n');

      const previewed = yield* preview(world, yield* writePublishPlan(world));

      expect(previewed.stdout).toContain(
        'Pull request: none yet\nVerification file: knip.json\nPush: ',
      );
    }),
  );

  it.effect('compares with the base of the plan repository when gh switches to a fork', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const forkBase = world.git(['rev-parse', 'main']).trim();
      const merged = commitInWorld(world, 'stomme.toml', 'schema = 1\n');

      world.gitHub.findBranchHead = (repository, name) => {
        if (name !== 'main') {
          return undefined;
        }

        return repository === 'sQVe/fyr' ? merged : forkBase;
      };

      world.head = commitInWorld(world, 'knip.json', '{}\n');

      const files = yield* writePublishPlan(world);

      world.gitHub.afterHeadsRead = () => {
        world.gitHub.defaultRepository = 'fork/fyr';
      };

      const previewed = yield* preview(world, files);

      expect(previewed.stdout).toContain(
        'Pull request: none yet\nVerification file: knip.json\nPush: ',
      );
    }),
  );

  it.effect('reports unknown verification files when the read of the base fails', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();

      world.gitHub.findBranchHead = () => {
        throw new GhCommandError({ message: 'HTTP 502', exitStatus: 1 });
      };

      const previewed = yield* preview(world, yield* writePublishPlan(world));

      expect(previewed.exitCode).toBe(0);

      expect(previewed.stdout).toContain(
        'Verification files: unknown (could not read main on GitHub: HTTP 502)\nPush: planned',
      );
    }),
  );

  it.effect('compares an open pull request with the base that it targets on GitHub', () =>
    Effect.gen(function* () {
      const pullRequest = existingPullRequest({ base: 'release' });
      const world = makePublishWorld([pullRequest]);

      world.pushToRemote(world.earlier);
      world.git(['branch', 'release', 'main']);

      const releaseOnGitHub = commitInWorld(world, 'stomme.toml', 'schema = 1\n');

      world.head = commitInWorld(world, 'knip.json', '{}\n');
      world.git(['branch', '--force', 'main', world.head]);

      const findBranchHead = world.gitHub.findBranchHead;

      world.gitHub.findBranchHead = (repository, branch) =>
        branch === 'release' ? releaseOnGitHub : findBranchHead(repository, branch);

      const files = yield* writePublishPlan(world, {
        lease: world.earlier,
        pullRequest: asRead(pullRequest),
      });

      const previewed = yield* preview(world, files);

      expect(previewed.stdout).toContain('/pull/30\nVerification file: knip.json\nPush: ');
    }),
  );

  it.effect('lists the verification files that a halted publish already pushed', () =>
    Effect.gen(function* () {
      const pullRequest = existingPullRequest();
      const world = makePublishWorld([pullRequest]);

      world.pushToRemote(world.earlier);
      world.head = commitInWorld(world, 'stomme.toml', 'schema = 1\n');

      const files = yield* writePublishPlan(world, {
        lease: world.earlier,
        pullRequest: asRead(pullRequest),
      });

      world.afterPush = () => {
        world.gitHub.pullRequests[0]!.title = 'feat: theirs';
      };

      const sent = yield* publishPreviewed(world, files);

      expect(sent.stdout).toContain(
        [
          'Stopped: the title of #30 changed since the read',
          'Verification file: stomme.toml',
          'Result: drift',
        ].join('\n'),
      );
    }),
  );

  it.effect('reports unknown verification files when the push may not have landed', () =>
    Effect.gen(function* () {
      const pullRequest = existingPullRequest();
      const world = makePublishWorld([pullRequest]);

      world.pushToRemote(world.earlier);
      world.head = commitInWorld(world, 'stomme.toml', 'schema = 1\n');

      const files = yield* writePublishPlan(world, {
        lease: world.earlier,
        pullRequest: asRead(pullRequest),
      });

      world.afterPush = () => {
        world.moveRemoteBranch();
      };

      const sent = yield* publishPreviewed(world, files);

      expect(sent.stdout).toContain(
        'Verification files: unknown (the push may not have reached the branch)\nResult: unknown',
      );

      expect(sent.stdout).not.toContain('Verification file: stomme.toml');
    }),
  );

  it.effect('reports unknown verification files when GitHub answers with no commit ID', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();

      world.gitHub.findBranchHead = () => 'main';

      const previewed = yield* preview(world, yield* writePublishPlan(world));

      expect(previewed.exitCode).toBe(0);

      expect(previewed.stdout).toMatch(
        /Verification files: unknown \(could not read main on GitHub: .+\)\nPush: planned/u,
      );
    }),
  );

  it.effect('names no verification files when a halted publish sent nothing', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();

      world.head = commitInWorld(world, 'stomme.toml', 'schema = 1\n');

      const files = yield* writePublishPlan(world);

      world.isPushFailing = true;

      const sent = yield* publishPreviewed(world, files);

      expect(sent.stdout).not.toContain('Verification file');
      expect(sent.stdout).toContain('Push: not sent new-branch\n');
    }),
  );

  it.effect('reports unknown verification files when the base on GitHub was not fetched', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();

      world.gitHub.findBranchHead = () => 'f'.repeat(40);

      const previewed = yield* preview(world, yield* writePublishPlan(world));

      expect(previewed.exitCode).toBe(0);

      expect(previewed.stdout).toContain(
        'Verification files: unknown (this repository lacks the latest commit of main on GitHub)\n',
      );
    }),
  );
});
