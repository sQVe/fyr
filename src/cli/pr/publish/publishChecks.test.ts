import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { runCliEffect, unusedPaths, withCliServices } from '../../../../tests/cliHarness.ts';
import type { FakePullRequest } from '../../../../tests/publishGitHub.ts';
import {
  asRead,
  digestOf,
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

const publish = ['pr', 'publish'];

const repositoryUrl = 'https://github.com/sQVe/fyr';

const preview = (world: PublishWorld, { planPath }: PlanFiles) =>
  runFyr(world, [...publish, planPath, '--dry-run']);

const findGitFolder = (world: PublishWorld): string =>
  world.git(['rev-parse', '--path-format=absolute', '--git-common-dir']).trim();

// Changes the saved parent output, and names its new digest in the plan.
const editSavedParent = (
  { planPath, parentPath }: PlanFiles,
  change: (text: string) => string,
): PlanFiles => {
  const parentText = readFileSync(parentPath, 'utf8');
  const editedParent = change(parentText);
  const parentDigest = digestOf(parentText);
  const editedDigest = digestOf(editedParent);
  const planText = readFileSync(planPath, 'utf8').replace(parentDigest, editedDigest);

  writeFileSync(parentPath, editedParent);
  writeFileSync(planPath, planText);

  return { planPath, parentPath, digest: digestOf(planText) };
};

// A pull request that holds every value of the default plan.
const wanted = (changes: Partial<FakePullRequest> = {}): FakePullRequest =>
  existingPullRequest({ body: 'Reads the thing.\n', isDraft: false, ...changes });

describe('the pull requests that fyr pr publish reads', () => {
  it.effect.each<[string, string | null]>([
    ['a fork', 'octocat/fyr'],
    ['a deleted fork', null],
  ])('ignores a pull request of the same branch name from %s', ([_name, headRepository]) =>
    Effect.gen(function* () {
      const world = makePublishWorld([existingPullRequest({ headRepository })]);
      const files = yield* writePublishPlan(world);

      const result = yield* preview(world, files);

      expect(result.stdout).toContain('Create: planned ready sQVe:feat/read into main\n');
    }),
  );

  it.effect('takes a pull request that holds every wanted value as the create', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.gitHub.pullRequests.push(wanted());

      const result = yield* preview(world, files);

      expect(result.stdout).toContain('Create: already ready');
    }),
  );

  it.effect.each<[string, FakePullRequest[]]>([
    ['another body', [wanted({ body: 'Theirs.\n' })]],
    ['another draft status', [wanted({ isDraft: true })]],
    ['another base', [wanted({ base: 'next' })]],
  ])('refuses a pull request that opened since the read with %s', ([_name, opened]) =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.gitHub.pullRequests.push(...opened);

      const result = yield* publishPreviewed(world, files);

      expect(result.stdout).toBe(
        'Drift: #30 opened for sQVe/fyr:feat/read since the read\nResult: drift\n',
      );

      expect(result.stderr).toBe('fyr: pr publish wrote nothing\n');
      expectNoWrite(world, undefined);
    }),
  );

  it.effect('previews writes that landed before as already in place', () =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;

      yield* publishPreviewed(world, files);

      const result = yield* preview(world, files);

      expect(result.stdout).toContain('Push: already fast-forward\n');
      expect(result.stdout).toContain('Edit: already title body #30\n');
      expect(result.stdout).toContain('Ready: already #30\n');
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
});

describe('the plan and the parent output of fyr pr publish', () => {
  it.effect.each<[string, Record<string, unknown>, string]>([
    ['a blank branch', { branch: ' ' }, 'plan.branch is blank'],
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
  ])('cannot run with %s', ([_name, changes, problem]) =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world, changes);

      const result = yield* preview(world, files);

      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain(problem);
      expectNoWrite(world, undefined);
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

  it.effect('says why when a parent output names no remote and no problem', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();

      const files = editSavedParent(yield* writePublishPlan(world), (text) =>
        text.replace(/"remote": ?"origin"/u, '"remote":null'),
      );

      const result = yield* publishPreviewed(world, files);

      expect(result.stdout).toBe(
        'Refused: the parent output names no push remote\nResult: refused\n',
      );

      expectNoWrite(world, undefined);
    }),
  );

  it.effect('refuses a push URL that stopped naming a repository on GitHub', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.git(['remote', 'set-url', 'origin', '/nowhere/fyr.git']);

      const result = yield* publishPreviewed(world, files);

      expect(result.stdout).toBe(
        'Refused: the push URL of origin names no repository on GitHub\nResult: refused\n',
      );
    }),
  );

  it.effect('cannot publish while another process publishes the branch', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);
      const folder = join(findGitFolder(world), 'fyr', 'pr-publish');

      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, `${digestOf('feat/read')}.lock`), '1');

      const result = yield* publishPreviewed(world, files);

      expect(result.stderr).toBe(
        'fyr: pr publish stopped: process 1 already publishes feat/read\n',
      );

      expectNoWrite(world, undefined);
    }),
  );

  it.effect('runs when GH_REPO is empty', () =>
    Effect.gen(function* () {
      const result = yield* runCliEffect(
        [...publish, '/nowhere/plan.json', '--dry-run'],
        unusedPaths,
        { ghRepository: '' },
      ).pipe(withCliServices);

      expect(result.stderr).toContain('/nowhere/plan.json');
      expect(result.stderr).not.toContain('GH_REPO');
    }),
  );
});

const publishUnderGrant = (world: PublishWorld, files: PlanFiles, token: string) =>
  runFyr(world, [...publish, files.planPath, '--token', token, '--sha256', files.digest]);

describe('the grant of fyr pr publish --token', () => {
  it.effect('publishes to the own pull request under an active grant', () =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;
      const token = yield* startGrant(world);

      const result = yield* publishUnderGrant(world, files, token);

      expect(result.stdout).toContain('Result: done\n');
      expect(writeNames(world)).toEqual(['edit', 'pr ready']);
    }),
  );

  it.effect('creates a pull request that does not exist yet under an active grant', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);
      const token = yield* startGrant(world);

      const result = yield* publishUnderGrant(world, files, token);

      expect(result.stdout).toContain('Result: done\n');
      expect(writeNames(world)).toEqual(['pr create']);
    }),
  );

  it.effect('needs approval for the pull request of a deleted account', () =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;
      const token = yield* startGrant(world);

      world.gitHub.pullRequests[0]!.author = null;

      const result = yield* publishUnderGrant(world, files, token);

      expect(result.stdout).toContain('#30 is by a deleted account');
      expectNoWrite(world, world.earlier);
    }),
  );

  it.effect('cannot run with a grant record that it cannot read', () =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;
      const token = yield* startGrant(world);
      const folder = join(findGitFolder(world), 'fyr', 'grants');
      const record = readdirSync(folder).find((name) => name.endsWith('.json'));

      writeFileSync(join(folder, String(record)), 'not a record');

      const result = yield* publishUnderGrant(world, files, token);

      expect(result.stdout).toBe('Result: could-not-run\n');
      expect(result.stderr).toContain(String(record));
      expectNoWrite(world, world.earlier);
    }),
  );
});

describe('the writes of fyr pr publish after another actor', () => {
  it.effect('passes gh no flag for a ready pull request, and --undo for a draft', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      yield* publishPreviewed(world, files);

      expect(world.gitHub.writes[0]?.at(-2)).toBe('--body-file');

      const { world: updated, ...updateFiles } = yield* makeUpdate;

      yield* publishPreviewed(updated, updateFiles);

      expect(updated.gitHub.writes[1]).toEqual(['pr', 'ready', '30', '--repo', repositoryUrl]);
    }),
  );

  it.effect.each<[string, FakePullRequest, number]>([
    ['another title', wanted({ number: 31, title: 'feat: theirs' }), 0],
    ['the same title', wanted({ number: 31 }), 5],
  ])('counts a lost create beside a pull request of %s', ([_name, other, exitCode]) =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.gitHub.failing = { kind: 'create', isApplied: true };

      world.gitHub.afterWrite = () => {
        world.gitHub.pullRequests.push(other);
      };

      const result = yield* publishPreviewed(world, files);

      expect(result.exitCode).toBe(exitCode);
    }),
  );

  it.effect('sends no create when the wanted pull request opened after the push', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.afterPush = () => {
        world.gitHub.pullRequests.push(wanted());
      };

      const result = yield* publishPreviewed(world, files);

      expect(result.stdout).toContain('Create: already ready');
      expect(world.gitHub.writes).toEqual([]);
    }),
  );

  it.effect('sends no edit when another actor made the same edit after the push', () =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;

      world.afterPush = () => {
        Object.assign(world.gitHub.pullRequests[0]!, {
          title: 'feat: read all',
          body: 'New body.\n',
        });
      };

      const result = yield* publishPreviewed(world, files);

      expect(result.stdout).toContain('Edit: already title body #30\nReady: landed #30\n');
      expect(writeNames(world)).toEqual(['pr ready']);
    }),
  );

  it.effect('sends no draft change when the status changed after the edit', () =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;

      world.gitHub.afterWrite = () => {
        world.gitHub.pullRequests[0]!.isDraft = false;
      };

      const result = yield* publishPreviewed(world, files);

      expect(result.stdout).toContain('Ready: already #30\n');
      expect(writeNames(world)).toEqual(['edit']);
    }),
  );

  it.effect('stops when the branch went back to the lease after the edit', () =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;

      world.gitHub.afterWrite = () => {
        world.pushToRemote(world.earlier);
      };

      const result = yield* publishPreviewed(world, files);

      expect(result.stdout).toContain(
        `Stopped: the head of feat/read is no longer ${world.head}\nResult: drift\n`,
      );

      expect(writeNames(world)).toEqual(['edit']);
    }),
  );

  it.effect.each<[string, (world: PublishWorld) => void]>([
    [
      'closed',
      (world) => {
        world.gitHub.pullRequests = [];
      },
    ],
    [
      'got another title',
      (world) => {
        world.gitHub.pullRequests[0]!.title = 'feat: theirs';
      },
    ],
  ])('leaves a failed edit unknown when the pull request %s', ([_name, change]) =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;

      world.gitHub.failing = { kind: 'edit', isApplied: false };

      world.gitHub.afterWrite = () => {
        change(world);
      };

      const result = yield* publishPreviewed(world, files);

      expect(result.stdout).toContain('Edit: unknown title body #30\n');
      expect(result.exitCode).toBe(5);
    }),
  );

  it.effect('names the draft status that a read back does not show', () =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;

      world.gitHub.afterWrite = (kind) => {
        if (kind === 'ready') {
          world.gitHub.pullRequests[0]!.isDraft = true;
        }
      };

      const result = yield* publishPreviewed(world, files);

      expect(result.stdout).toContain(
        'Ready: unknown #30\nStopped: #30 does not show the planned draft status\n',
      );
    }),
  );
});
