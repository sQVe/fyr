import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import {
  describeResult,
  digestOf,
  existingPullRequest,
  expectNoWrite,
  makePublishWorld,
  makeUpdate,
  previewInWorld,
  publishInWorld,
  startGrant,
  writePublishPlan,
} from '../../../../tests/publishWorld.ts';
import type { PlanFiles, PublishWorld } from '../../../../tests/publishWorld.ts';
import { findResultTag } from '../../publish/publish.ts';

const drift = (text: string) => ({ outcome: 'stopped', problems: [{ kind: 'drift', text }] });

const refused = (text: string) => ({ outcome: 'stopped', problems: [{ kind: 'refused', text }] });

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

describe('the saved parent output of a preflight', () => {
  it.effect.each<[string, Record<string, unknown>, string]>([
    [
      'another head branch',
      { branch: 'feat/other' },
      'the parent output is for the head feat/read, and the plan has feat/other',
    ],
    [
      'another base branch',
      { base: 'next' },
      'the parent output is for the base main, and the plan has next',
    ],
    [
      'a pull request that the plan lacks',
      {},
      'the parent output names #30, and the plan names no pull request',
    ],
  ])('drifts when it is for %s', ([name, changes, problem]) =>
    Effect.gen(function* () {
      const hasPullRequest = name === 'a pull request that the plan lacks';
      const open = hasPullRequest ? [existingPullRequest()] : [];
      const world = makePublishWorld(open);
      const files = yield* writePublishPlan(world, changes);

      expect(yield* publishInWorld(world, files)).toEqual(drift(problem));
      expectNoWrite(world, undefined);
    }),
  );

  it.effect('drifts when it has a problem', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();

      world.git(['remote', 'set-url', 'origin', '/nowhere/fyr.git']);

      const files = yield* writePublishPlan(world);
      const result = yield* publishInWorld(world, files);

      expect(describeResult(result)).toContain(
        'Drift: the parent output has a problem: feat/read pushes',
      );

      expectNoWrite(world, undefined);
    }),
  );

  it.effect('says why when it names no remote and no problem', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();

      const files = editSavedParent(yield* writePublishPlan(world), (text) =>
        text.replace(/"remote": ?"origin"/u, '"remote":null'),
      );

      const result = yield* publishInWorld(world, files);

      expect(result).toEqual(refused('the parent output names no push remote'));
      expectNoWrite(world, undefined);
    }),
  );
});

describe('the push remote of a preflight', () => {
  it.effect('refuses a remote with more than one push URL', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const url = 'https://github.com/sQVe/fyr.git';

      world.git(['remote', 'set-url', '--add', '--push', 'origin', url]);
      world.git(['remote', 'set-url', '--add', '--push', 'origin', url]);

      const files = yield* writePublishPlan(world);
      const result = yield* publishInWorld(world, files);

      expect(result).toEqual(
        refused('the remote origin has 2 push URLs, and publish needs exactly one'),
      );

      expectNoWrite(world, undefined);
    }),
  );

  it.effect('refuses a remote that is gone, with no push URL', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.git(['remote', 'remove', 'origin']);

      expect(yield* publishInWorld(world, files)).toEqual(
        refused('the remote origin has 0 push URLs, and publish needs exactly one'),
      );
    }),
  );

  it.effect('refuses a push URL that stopped naming a repository on GitHub', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.git(['remote', 'set-url', 'origin', '/nowhere/fyr.git']);

      expect(yield* publishInWorld(world, files)).toEqual(
        refused('the push URL of origin names no repository on GitHub'),
      );
    }),
  );
});

describe('the repository of a preflight', () => {
  it.effect('drifts with no write when gh uses another repository than the plan names', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.gitHub.defaultRepository = 'sQVe/other';

      expect(yield* publishInWorld(world, files)).toEqual(
        drift('gh uses the repository sQVe/other, and the plan has sQVe/fyr'),
      );

      expectNoWrite(world, undefined);
    }),
  );

  it.effect('takes the repository of the plan in any case', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world, { repository: 'sqve/FYR' });

      expect(findResultTag(yield* previewInWorld(world, files))).toBe('previewed');
    }),
  );
});

describe('the push URL of a preflight', () => {
  it.effect('is the one that the live parent digest covers', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);
      const { runGit } = world;
      let urlReads = 0;

      // The config names another repository for the first read of the push URL alone.
      world.runGit = (gitArguments, environment) => {
        if (!gitArguments.includes('get-url')) {
          return runGit(gitArguments, environment);
        }

        urlReads += 1;

        return urlReads === 1
          ? 'https://github.com/octocat/fyr.git\n'
          : runGit(gitArguments, environment);
      };

      const result = yield* publishInWorld(world, files);

      expect(findResultTag(result)).toBe('drift');
      expectNoWrite(world, undefined);
    }),
  );
});

describe('the live state of a preflight', () => {
  it.effect('drifts when a parent appeared and the stack tools are missing', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.gitHub.isParentWithoutStackTools = true;

      const result = yield* publishInWorld(world, files);

      expect(describeResult(result)).toContain('Drift: gh-stack is not installed');
      expectNoWrite(world, undefined);
    }),
  );

  it.effect.each<[string, (world: PublishWorld) => void, string]>([
    [
      'the live parent digest changed',
      (world) => {
        world.git(['remote', 'add', 'fork', 'https://github.com/sQVe/other.git']);
        world.git(['config', 'branch.feat/read.pushRemote', 'fork']);
      },
      'the parent, a stack or the remote changed since the checked output; check again',
    ],
    [
      'the title changed',
      (world) => {
        world.gitHub.pullRequests[0]!.title = 'feat: theirs';
      },
      'the title of #30 changed since the read',
    ],
    [
      'the remote branch moved',
      (world) => {
        world.moveRemoteBranch();
      },
      'the head is',
    ],
  ])('drifts with no write when %s', ([_name, change, problem]) =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;

      change(world);

      const remoteHead = world.remoteHead();
      const result = yield* publishInWorld(world, files);

      expect(findResultTag(result)).toBe('drift');

      expect(describeResult(result)).toContain(`Drift: ${problem}`);

      expectNoWrite(world, remoteHead);
    }),
  );

  it.effect.each<[string, string | null]>([
    ['a fork', 'octocat/fyr'],
    ['a deleted fork', null],
  ])('ignores a pull request of the same branch name from %s', ([_name, headRepository]) =>
    Effect.gen(function* () {
      const world = makePublishWorld([existingPullRequest({ headRepository })]);
      const files = yield* writePublishPlan(world);

      expect(yield* previewInWorld(world, files)).toMatchObject({
        writes: [{ kind: 'push' }, { kind: 'create', state: 'planned', head: 'sQVe:feat/read' }],
      });
    }),
  );

  it.effect('cannot run with a lease that the repository lacks', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();

      world.pushToRemote(world.head);

      const files = yield* writePublishPlan(world, { lease: 'f'.repeat(40) });
      const failure = yield* previewInWorld(world, files).pipe(Effect.flip);

      expect(failure.message).toBe(
        `this repository lacks ${'f'.repeat(40)}, the head in the plan; fetch it first`,
      );
    }),
  );

  it.effect('finds writes that landed before already in place', () =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;

      yield* publishInWorld(world, files);

      expect(yield* previewInWorld(world, files)).toMatchObject({
        writes: [
          { kind: 'push', state: 'already', isForcePush: false },
          { kind: 'edit', state: 'already', title: 'feat: read all', body: 'New body.\n' },
          { kind: 'draft', state: 'already', isDraft: false },
        ],
      });
    }),
  );

  it.effect('reads the rules that rewrite a URL once', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);
      const { runGit } = world;
      const ruleReads: string[][] = [];

      world.runGit = (gitArguments, environment) => {
        if (gitArguments.includes('--get-regexp')) {
          ruleReads.push(gitArguments);
        }

        return runGit(gitArguments, environment);
      };

      const preview = yield* previewInWorld(world, files);

      expect(preview.outcome).toBe('clear');
      expect(ruleReads).toHaveLength(1);
    }),
  );
});

describe('the grant of a preflight', () => {
  it.effect('clears the writes that an active grant of the branch covers', () =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;
      const token = yield* startGrant(world);

      const preview = yield* previewInWorld(world, files, token);

      expect(findResultTag(preview)).toBe('previewed');
    }),
  );

  it.effect('judges the grant against the repository that the push goes to', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();

      world.git(['remote', 'set-url', 'origin', 'https://github.com/octocat/fyr.git']);

      const files = yield* writePublishPlan(world);
      const token = yield* startGrant(world);

      expect(yield* publishInWorld(world, files, token)).toEqual({
        outcome: 'stopped',
        problems: [
          {
            kind: 'needs-approval',
            text: 'the head is in octocat/fyr, and a grant covers a branch of sQVe/fyr',
          },
        ],
      });

      expectNoWrite(world, undefined);
    }),
  );

  it.effect('judges the grant against the author of the live pull request', () =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;
      const token = yield* startGrant(world);

      world.gitHub.pullRequests[0]!.author = null;

      const result = yield* publishInWorld(world, files, token);

      expect(describeResult(result)).toContain('#30 is by a deleted account');

      expectNoWrite(world, world.earlier);
    }),
  );

  it.effect('reports drift over a missing grant', () =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;

      world.gitHub.pullRequests[0]!.title = 'feat: theirs';

      const result = yield* publishInWorld(world, files, 'ab'.repeat(16));

      expect(findResultTag(result)).toBe('drift');
    }),
  );

  it.effect('cannot run with a grant record that it cannot read', () =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;
      const token = yield* startGrant(world);
      const gitFolder = world.git(['rev-parse', '--path-format=absolute', '--git-common-dir']);
      const folder = join(gitFolder.trim(), 'fyr', 'grants');

      const record = readdirSync(folder).find((name) => name.endsWith('.json'));

      writeFileSync(join(folder, String(record)), 'not a record');

      const failure = yield* publishInWorld(world, files, token).pipe(Effect.flip);

      expect(failure).toMatchObject({ _tag: 'PublishInputError' });
      expect(failure.message).toContain(String(record));

      expectNoWrite(world, world.earlier);
    }),
  );
});
