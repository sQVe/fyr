import { existsSync } from 'node:fs';

import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import type { FakePullRequest } from '../../../../tests/publishGitHub.ts';
import {
  asRead,
  describeResult,
  existingPullRequest,
  makePublishWorld,
  makeUpdate,
  publishInWorld,
  startGrant,
  writeNames,
  writePublishPlan,
} from '../../../../tests/publishWorld.ts';
import type { PublishWorld } from '../../../../tests/publishWorld.ts';
import { CommandFailureError } from '../../process.ts';
import { findResultTag } from '../../publish/publish.ts';

const repositoryUrl = 'https://github.com/sQVe/fyr';

const textFields = /^(?:title|body)=/u;

// A pull request that holds every value of the default plan.
const wanted = (changes: Partial<FakePullRequest> = {}): FakePullRequest =>
  existingPullRequest({ body: 'Reads the thing.\n', isDraft: false, ...changes });

describe('the edit of a pull request', () => {
  it.effect.each<[string, string, Record<string, string>]>([
    ['title', 'body', { body: 'New body.\n' }],
    ['body', 'title', { title: 'feat: read all' }],
  ])('sends no %s with an edit of the %s alone', ([_left, changed, changes]) =>
    Effect.gen(function* () {
      const pullRequest = existingPullRequest();
      const world = makePublishWorld([pullRequest]);

      world.pushToRemote(world.head);

      const files = yield* writePublishPlan(world, {
        lease: world.head,
        pullRequest: asRead(pullRequest),
        title: pullRequest.title,
        body: pullRequest.body,
        draft: pullRequest.isDraft,
        ...changes,
      });

      const result = yield* publishInWorld(world, files);

      const sent = world.gitHub.writes.flatMap((ghArguments) =>
        ghArguments.filter((argument) => textFields.test(argument)),
      );

      const sentNames = sent.map((field) => field.slice(0, field.indexOf('=')));

      expect(result.outcome).toBe('published');
      const isFileRead = world.gitHub.writes.flat().includes('-F');

      expect(sentNames).toEqual([changed]);
      expect(isFileRead).toBe(changed === 'body');
      expect(world.gitHub.pullRequests[0]).toMatchObject(changes);
    }),
  );

  it.effect.each<[string, string]>([
    ['the body', 'feat: read'],
    ['the title and body', 'feat: read all'],
  ])('sends a body of 200,000 bytes from a file in an edit of %s', ([_parts, title]) =>
    Effect.gen(function* () {
      const pullRequest = existingPullRequest();
      const world = makePublishWorld([pullRequest]);
      const body = 'long '.repeat(40_000);

      world.pushToRemote(world.head);

      const files = yield* writePublishPlan(world, {
        lease: world.head,
        pullRequest: asRead(pullRequest),
        title,
        body,
        draft: pullRequest.isDraft,
      });

      const result = yield* publishInWorld(world, files);

      const sent = world.gitHub.writes.flat();
      const bodyFields = sent.filter((argument) => argument.startsWith('body='));
      const bodyPath = bodyFields[0]?.slice('body=@'.length) ?? '';

      expect(findResultTag(result)).toBe('done');
      expect(sent.filter((argument) => argument.includes('long long'))).toHaveLength(0);
      expect(world.gitHub.pullRequests[0]?.body === body).toBe(true);
      expect(bodyFields).toHaveLength(1);
      expect(existsSync(bodyPath)).toBe(false);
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

      const result = yield* publishInWorld(world, files);

      expect(describeResult(result)).toContain('Edit: landed body #30\nDraft: landed #30\n');
      expect(world.pushes).toEqual([]);
      expect(writeNames(world)).toEqual(['edit', 'pr ready']);
      expect(world.gitHub.writes[0]?.some((argument) => argument.startsWith('title='))).toBe(false);
      expect(world.gitHub.pullRequests[0]?.isDraft).toBe(true);
    }),
  );

  it.effect('passes gh no flag for a ready pull request', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();

      yield* publishInWorld(world, yield* writePublishPlan(world));

      expect(world.gitHub.writes[0]?.at(-2)).toBe('--body-file');

      const { world: updated, ...updateFiles } = yield* makeUpdate;

      yield* publishInWorld(updated, updateFiles);

      expect(updated.gitHub.writes[1]).toEqual(['pr', 'ready', '30', '--repo', repositoryUrl]);
    }),
  );
});

describe('the read back of an edit of one part', () => {
  const theirs = { title: 'feat: theirs', body: 'Their body.' };

  // Publishes an edit of one part, while another actor changes the other part during the call.
  const editBesideAnother = (part: 'title' | 'body', isApplied: boolean | undefined) =>
    Effect.gen(function* () {
      const pullRequest = existingPullRequest();
      const world = makePublishWorld([pullRequest]);

      world.pushToRemote(world.head);

      const changes = { title: 'feat: read all', body: 'New body.\n' };

      const files = yield* writePublishPlan(world, {
        lease: world.head,
        pullRequest: asRead(pullRequest),
        title: pullRequest.title,
        body: pullRequest.body,
        draft: pullRequest.isDraft,
        [part]: changes[part],
      });

      if (isApplied !== undefined) {
        world.gitHub.failing = { kind: 'edit', isApplied };
      }

      const other = part === 'title' ? 'body' : 'title';

      world.gitHub.afterWrite = () => {
        world.gitHub.pullRequests[0]![other] = theirs[other];
      };

      return yield* publishInWorld(world, files);
    });

  it.effect.each<['title' | 'body', string, boolean | undefined]>([
    ['title', 'answered', undefined],
    ['body', 'answered', undefined],
    ['title', 'lost its answer', true],
  ])('confirms a sent %s that %s beside another change', ([part, _name, isApplied]) =>
    Effect.gen(function* () {
      const result = yield* editBesideAnother(part, isApplied);

      expect(describeResult(result)).toContain(`Edit: landed ${part} #30\n`);
      expect(findResultTag(result)).toBe('done');
    }),
  );

  it.effect('counts a failed title edit as not sent beside a change of the body', () =>
    Effect.gen(function* () {
      const result = yield* editBesideAnother('title', false);

      expect(describeResult(result)).toContain('Edit: not sent title #30\n');
      expect(findResultTag(result)).toBe('failed-call');
    }),
  );
});

const existsRefusal = (head: string, base: string): string =>
  `a pull request for branch "${head}" into branch "${base}" already exists:\n` +
  'https://github.com/sQVe/fyr/pull/30';

describe('a failed write', () => {
  it.effect.each(['edit', 'ready'] as const)(
    'reads a failed %s back as not sent, and a retry sends only what did not land',
    (kind) =>
      Effect.gen(function* () {
        const { world, ...files } = yield* makeUpdate;

        world.gitHub.failing = { kind, isApplied: false };

        const failed = yield* publishInWorld(world, files);
        const sentBefore = world.gitHub.writes.length;
        const retried = yield* publishInWorld(world, files);

        expect(findResultTag(failed)).toBe('failed-call');
        expect(describeResult(retried)).toContain('Push: already fast-forward\n');
        expect(findResultTag(retried)).toBe('done');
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

      const failed = yield* publishInWorld(world, files);

      expect(describeResult(failed)).toContain('Push: not sent new-branch\nCreate: not sent');
      expect(findResultTag(failed)).toBe('failed-call');
      expect(world.gitHub.writes).toEqual([]);

      const retried = yield* publishInWorld(world, files);

      expect(findResultTag(retried)).toBe('done');
      expect(writeNames(world)).toEqual(['pr create']);
    }),
  );

  it.effect('finds a create whose answer was lost, and does not send it again', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.gitHub.failing = { kind: 'create', isApplied: true };

      const result = yield* publishInWorld(world, files);
      const retried = yield* publishInWorld(world, files);

      expect(describeResult(result)).toContain('Create: landed ready');

      expect(describeResult(result)).toContain(
        'Pull request: https://github.com/sQVe/fyr/pull/30\n',
      );

      expect(findResultTag(result)).toBe('done');
      expect(describeResult(retried)).toContain('Create: already ready');
      expect(findResultTag(retried)).toBe('done');
      expect(writeNames(world)).toEqual(['pr create']);
    }),
  );

  it.effect.each(['sQVe:feat/read', 'feat/read'])(
    'stops with drift when gh refuses a create for an open pull request of %s',
    (head) =>
      Effect.gen(function* () {
        const world = makePublishWorld();
        const files = yield* writePublishPlan(world);
        const message = existsRefusal(head, 'main');

        world.gitHub.failing = { kind: 'create', isApplied: false, message };

        const result = yield* publishInWorld(world, files);

        expect(describeResult(result)).toContain('Create: not sent ready');
        expect(describeResult(result)).toContain(`Stopped: ${message}\n`);
        expect(findResultTag(result)).toBe('drift');
      }),
  );

  it.effect.each<[string, string]>([
    ['another head', existsRefusal('sQVe:feat/other', 'main')],
    ['another base', existsRefusal('sQVe:feat/read', 'next')],
  ])('leaves a create unknown when gh refuses %s', ([_name, message]) =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.gitHub.failing = { kind: 'create', isApplied: false, message };

      const result = yield* publishInWorld(world, files);

      expect(findResultTag(result)).toBe('unknown');
    }),
  );

  it.effect.each<[string, FakePullRequest, string]>([
    ['another title', wanted({ number: 31, title: 'feat: theirs' }), 'done'],
    ['the same title', wanted({ number: 31 }), 'unknown'],
  ])('counts a lost create beside a pull request of %s', ([_name, other, tag]) =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.gitHub.failing = { kind: 'create', isApplied: true };

      world.gitHub.afterWrite = () => {
        world.gitHub.pullRequests.push(other);
      };

      const result = yield* publishInWorld(world, files);

      expect(findResultTag(result)).toBe(tag);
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
    [
      'got another body',
      (world) => {
        world.gitHub.pullRequests[0]!.body = 'Their body.';
      },
    ],
  ])('leaves a failed edit unknown when the pull request %s', ([_name, change]) =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;

      world.gitHub.failing = { kind: 'edit', isApplied: false };

      world.gitHub.afterWrite = () => {
        change(world);
      };

      const result = yield* publishInWorld(world, files);

      expect(describeResult(result)).toContain('Edit: unknown title body #30\n');
      expect(findResultTag(result)).toBe('unknown');
    }),
  );
});

describe('the recheck of a write after another actor', () => {
  it.effect('stops before an edit when the title changed after the push', () =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;

      world.afterPush = () => {
        world.gitHub.pullRequests[0]!.title = 'feat: theirs';
      };

      const result = yield* publishInWorld(world, files);

      expect(describeResult(result)).toContain(
        'Stopped: the title of #30 changed since the read\n',
      );

      expect(findResultTag(result)).toBe('drift');
      expect(world.gitHub.writes).toEqual([]);
    }),
  );

  it.effect('stops before the draft change when the branch moved after the edit', () =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;

      world.gitHub.afterWrite = () => {
        world.moveRemoteBranch();
      };

      const result = yield* publishInWorld(world, files);

      expect(describeResult(result)).toContain(
        'Edit: landed title body #30\nReady: not sent #30\n',
      );

      expect(findResultTag(result)).toBe('drift');
      expect(writeNames(world)).toEqual(['edit']);
    }),
  );

  it.effect('stops when the branch went back to the lease after the edit', () =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;

      world.gitHub.afterWrite = () => {
        world.pushToRemote(world.earlier);
      };

      const result = yield* publishInWorld(world, files);

      expect(describeResult(result)).toContain(
        `Stopped: the head of feat/read is no longer ${world.head}\n`,
      );

      expect(findResultTag(result)).toBe('drift');
      expect(writeNames(world)).toEqual(['edit']);
    }),
  );

  it.effect('sends no create when the wanted pull request opened after the push', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.afterPush = () => {
        world.gitHub.pullRequests.push(wanted());
      };

      const result = yield* publishInWorld(world, files);

      expect(describeResult(result)).toBe(
        'Push: landed new-branch\nCreate: already ready sQVe:feat/read into main\n' +
          'Pull request: https://github.com/sQVe/fyr/pull/30\n',
      );

      expect(world.gitHub.writes).toEqual([]);
    }),
  );

  it.effect('names the pull request that opened beside a push whose answer was lost', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.afterPush = () => {
        world.gitHub.pullRequests.push(wanted());

        throw new CommandFailureError('the remote end hung up', 128);
      };

      const result = yield* publishInWorld(world, files);

      expect(describeResult(result)).toContain(
        'Pull request: https://github.com/sQVe/fyr/pull/30\n',
      );

      expect(findResultTag(result)).toBe('done');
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

      const result = yield* publishInWorld(world, files);

      expect(describeResult(result)).toContain('Edit: already title body #30\nReady: landed #30\n');

      expect(writeNames(world)).toEqual(['pr ready']);
    }),
  );

  it.effect('sends no draft change when the status changed after the edit', () =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;

      world.gitHub.afterWrite = () => {
        world.gitHub.pullRequests[0]!.isDraft = false;
      };

      const result = yield* publishInWorld(world, files);

      expect(describeResult(result)).toContain('Ready: already #30\n');
      expect(writeNames(world)).toEqual(['edit']);
    }),
  );
});

describe('the repository that gh uses during a run', () => {
  it.effect('sends no create when it changed after the push', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.afterPush = () => {
        world.gitHub.defaultRepository = 'sQVe/other';
      };

      const result = yield* publishInWorld(world, files);

      expect(describeResult(result)).toContain(
        'Stopped: gh uses the repository sQVe/other, and the plan has sQVe/fyr\n',
      );

      expect(findResultTag(result)).toBe('drift');
      expect(world.gitHub.writes).toEqual([]);
    }),
  );

  it.effect('does not count a create of another repository after a lost push answer', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.afterPush = () => {
        world.gitHub.defaultRepository = 'sQVe/other';
        world.gitHub.pullRequests.push(wanted());

        throw new CommandFailureError('the remote end hung up', 128);
      };

      const result = yield* publishInWorld(world, files);

      expect(describeResult(result)).toContain('Create: not sent ready');
      expect(findResultTag(result)).toBe('failed-call');
    }),
  );

  it.effect.each<[string, boolean]>([
    ['a create', false],
    ['a create whose answer was lost', true],
  ])('does not confirm %s from another repository', ([_name, isAnswerLost]) =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      if (isAnswerLost) {
        world.gitHub.failing = { kind: 'create', isApplied: true };
      }

      world.gitHub.afterWrite = () => {
        world.gitHub.defaultRepository = 'sQVe/other';
      };

      const result = yield* publishInWorld(world, files);

      expect(findResultTag(result)).toBe('unknown');
    }),
  );

  it.effect('names the other repository as why a sent create is unknown', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.gitHub.afterWrite = () => {
        world.gitHub.defaultRepository = 'sQVe/other';
      };

      const result = yield* publishInWorld(world, files);

      expect(describeResult(result)).toContain(
        'Stopped: gh uses the repository sQVe/other, and the plan has sQVe/fyr\n',
      );
    }),
  );
});

describe('the read back of a write', () => {
  it.effect('reports a push that the remote does not show as unknown', () =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;

      world.afterPush = () => {
        world.moveRemoteBranch();
      };

      const result = yield* publishInWorld(world, files);

      expect(findResultTag(result)).toBe('unknown');
      expect(describeResult(result)).toContain('Push: unknown fast-forward');
      expect(world.gitHub.writes).toEqual([]);
    }),
  );

  it.effect('reports a create that it does not show as unknown', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      world.gitHub.afterWrite = () => {
        world.gitHub.pullRequests[0]!.title = 'feat: theirs';
      };

      const result = yield* publishInWorld(world, files);

      expect(describeResult(result)).toContain(
        'Create: unknown ready sQVe:feat/read into main\n' +
          'Stopped: no single open pull request of sQVe/fyr:feat/read with every planned value shows\n',
      );

      expect(findResultTag(result)).toBe('unknown');
    }),
  );

  it.effect.each<[string, Partial<FakePullRequest>, boolean]>([
    ['body', { body: 'Their body.' }, false],
    ['draft status', { isDraft: true }, false],
    ['base', { base: 'next' }, false],
    ['body after a lost answer', { body: 'Their body.' }, true],
  ])('does not take a pull request with another %s as its create', ([_part, change, isLost]) =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);

      if (isLost) {
        world.gitHub.failing = { kind: 'create', isApplied: true };
      }

      world.gitHub.afterWrite = () => {
        Object.assign(world.gitHub.pullRequests[0]!, change);
      };

      const result = yield* publishInWorld(world, files);

      expect(describeResult(result)).toContain('Create: unknown ready');
      expect(findResultTag(result)).toBe('unknown');
    }),
  );

  it.effect('reports an edit that it does not show as unknown', () =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;

      world.gitHub.afterWrite = (kind) => {
        if (kind === 'edit') {
          world.gitHub.pullRequests[0]!.title = 'feat: theirs';
        }
      };

      const result = yield* publishInWorld(world, files);

      expect(describeResult(result)).toContain(
        'Edit: unknown title body #30\nReady: not sent #30\n',
      );

      expect(findResultTag(result)).toBe('unknown');
      expect(writeNames(world)).toEqual(['edit']);
    }),
  );

  it.effect.each<['edit' | 'ready', string]>([
    ['edit', '#30 does not show the sent edit'],
    ['ready', '#30 does not show the planned draft status'],
  ])('says what is missing when the pull request closes after the %s', ([closing, reason]) =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;

      world.gitHub.afterWrite = (kind) => {
        if (kind === closing) {
          world.gitHub.pullRequests = [];
        }
      };

      const result = yield* publishInWorld(world, files);

      expect(describeResult(result)).toContain(`Stopped: ${reason}\n`);
      expect(findResultTag(result)).toBe('unknown');
    }),
  );

  it.effect('leaves a failed draft change unknown when the pull request closed', () =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;

      world.gitHub.failing = { kind: 'ready', isApplied: false };

      world.gitHub.afterWrite = (kind) => {
        if (kind === 'ready') {
          world.gitHub.pullRequests = [];
        }
      };

      const result = yield* publishInWorld(world, files);

      expect(describeResult(result)).toContain('Ready: unknown #30\n');
    }),
  );

  it.effect('names the draft status that it does not show', () =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;

      world.gitHub.afterWrite = (kind) => {
        if (kind === 'ready') {
          world.gitHub.pullRequests[0]!.isDraft = true;
        }
      };

      const result = yield* publishInWorld(world, files);

      expect(describeResult(result)).toContain(
        'Ready: unknown #30\nStopped: #30 does not show the planned draft status\n',
      );
    }),
  );
});

describe('a write under a grant', () => {
  it.effect('publishes to the own pull request under an active grant', () =>
    Effect.gen(function* () {
      const { world, ...files } = yield* makeUpdate;
      const token = yield* startGrant(world);

      const result = yield* publishInWorld(world, files, token);

      expect(findResultTag(result)).toBe('done');
      expect(writeNames(world)).toEqual(['edit', 'pr ready']);
    }),
  );

  it.effect('creates a pull request that does not exist yet under an active grant', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const files = yield* writePublishPlan(world);
      const token = yield* startGrant(world);

      const result = yield* publishInWorld(world, files, token);

      expect(findResultTag(result)).toBe('done');
      expect(writeNames(world)).toEqual(['pr create']);
    }),
  );
});
