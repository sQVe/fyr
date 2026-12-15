import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { it } from '@effect/vitest';
import { Effect, FileSystem } from 'effect';
import { describe, expect } from 'vitest';

import { refuseGh } from '../../../../tests/cliHarness.ts';
import { makeFeedbackGh } from '../../../../tests/feedbackGh.ts';
import {
  effectsWith,
  findPublishFailure,
  isReadCall,
  makeHistory,
  previewWith,
  publishThreadFixture,
  publishWithLock,
  withPublishFakes,
  writePlan,
} from '../../../../tests/feedbackPublish.ts';
import { actionsCheckRun } from '../../../../tests/feedbackResponse.ts';
import {
  earlierHead,
  head,
  pullRequestId,
  pullRequestUrl,
} from '../../../../tests/pullRequestResponse.ts';
import { Lock } from '../../lock.ts';
import { PublishInputError } from '../../publish/json.ts';
import { PublishLockError } from '../../publish/publish.ts';
import type { RunGh } from '../gh/gh.ts';
import { publishFeedback } from './publish.ts';

interface SavedPlan {
  document: { path: string; sha256: string };
}

const { thread, reply } = publishThreadFixture;
const lockName = `${pullRequestId}.lock`;

const findLockFolder = (repositoryFolder: string): string =>
  join(repositoryFolder, '.git/fyr/pr-feedback');

const readPlan = (planPath: string): SavedPlan =>
  JSON.parse(readFileSync(planPath, 'utf8')) as SavedPlan;

describe('previewPublish', () => {
  it.effect('gives the writes of a plan whose targets hold, with the digest of the plan file', () =>
    Effect.gen(function* () {
      const gitHub = { threads: [thread] };
      const { planPath, digest } = writePlan({ replies: [reply], body: 'New body.' }, gitHub);

      const preview = yield* previewWith(planPath, effectsWith(makeFeedbackGh(gitHub)));

      expect(preview).toMatchObject({
        outcome: 'clear',
        url: pullRequestUrl,
        digest,
        writes: [
          { kind: 'body', state: 'planned', from: 'Adds the read.', to: 'New body.' },
          { kind: 'reply', state: 'planned', body: 'Not worth changing.' },
        ],
      });
    }),
  );

  it.effect('gives another digest after any change to the plan file', () =>
    Effect.gen(function* () {
      const { planPath, digest } = writePlan({}, {});

      writeFileSync(planPath, `${readFileSync(planPath, 'utf8')}\n`);

      const preview = yield* previewWith(planPath, effectsWith(makeFeedbackGh({})));

      expect(preview).toMatchObject({ outcome: 'clear' });
      expect(preview).not.toMatchObject({ digest });
    }),
  );

  it.effect('stops with the drift when a target changed since the document was read', () =>
    Effect.gen(function* () {
      const { planPath } = writePlan({ replies: [reply] }, { threads: [thread] });
      const after = { threads: [thread], details: { headRefOid: earlierHead } };

      expect(yield* previewWith(planPath, effectsWith(makeFeedbackGh(after)))).toEqual({
        outcome: 'stopped',
        problems: [
          { kind: 'drift', text: `the head is ${earlierHead}, and the document has ${head}` },
        ],
      });
    }),
  );

  it.effect('refuses a document that changed after the plan named its digest', () =>
    Effect.gen(function* () {
      const { planPath, documentPath } = writePlan({}, {});
      const named = readPlan(planPath).document.sha256;

      writeFileSync(documentPath, '{}');

      expect(yield* Effect.flip(previewWith(planPath, effectsWith(refuseGh)))).toEqual(
        new PublishInputError({
          message:
            `the document ${documentPath} has the digest ` +
            '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a, ' +
            `and the plan names ${named}`,
        }),
      );
    }),
  );

  it.effect.each([
    ['is no JSON', Buffer.from('{"mode":'), 'is not JSON'],
    ['is no UTF-8 text', Buffer.from([0x7b, 0xff, 0x7d]), 'is not UTF-8 text'],
  ] as const)('refuses a plan file that %s', ([_name, content, problem]) =>
    Effect.gen(function* () {
      const { planPath } = writePlan({}, {});

      writeFileSync(planPath, content);

      expect(yield* Effect.flip(previewWith(planPath, effectsWith(refuseGh)))).toEqual(
        new PublishInputError({ message: `the plan ${planPath} ${problem}` }),
      );
    }),
  );

  it.effect('refuses a plan that its document cannot carry, before it reads the pull request', () =>
    Effect.gen(function* () {
      const { planPath } = writePlan({ resolves: ['thread-9'] }, {});

      expect(yield* Effect.flip(previewWith(planPath, effectsWith(refuseGh)))).toEqual(
        new PublishInputError({
          message: 'plan.resolves[0] names the thread thread-9, which the document does not hold',
        }),
      );
    }),
  );

  it.effect('passes on the failure to read a plan file that does not exist', () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        previewWith('/nonexistent/plan.json', effectsWith(refuseGh)),
      );

      expect(failure).toMatchObject({ _tag: 'PlatformError', reason: { _tag: 'NotFound' } });
    }),
  );

  it.effect('refuses a document file that is no JSON', () =>
    Effect.gen(function* () {
      const { planPath, documentPath } = writePlan({}, {});
      const plan = readPlan(planPath);
      const broken = '{"pullRequest":';

      writeFileSync(documentPath, broken);
      plan.document.sha256 = createHash('sha256').update(broken).digest('hex');
      writeFileSync(planPath, JSON.stringify(plan));

      expect(yield* Effect.flip(previewWith(planPath, effectsWith(refuseGh)))).toEqual(
        new PublishInputError({ message: `the document ${documentPath} is not JSON` }),
      );
    }),
  );
});

describe('publishFeedback', () => {
  const { gitHub } = publishThreadFixture;

  it.effect('refuses a plan whose digest is not the given one, before it reads anything else', () =>
    Effect.gen(function* () {
      const { planPath, documentPath, digest } = writePlan({ replies: [reply] }, gitHub);
      const edited = readFileSync(planPath, 'utf8').replace('Not worth changing.', 'Wrong.');

      writeFileSync(planPath, edited);
      writeFileSync(documentPath, '{}');

      const { message } = yield* findPublishFailure(planPath, digest, effectsWith(refuseGh));

      expect(message).toMatch(
        /^the plan .*plan\.json has the digest [0-9a-f]{64}, and the given digest is [0-9a-f]{64}; preview the plan again$/u,
      );
    }),
  );

  it.effect('reports the digest mismatch when the edited plan is invalid JSON', () =>
    Effect.gen(function* () {
      const { planPath, digest } = writePlan({}, {});
      const broken = '{"mode":';
      const editedDigest = createHash('sha256').update(broken).digest('hex');

      writeFileSync(planPath, broken);

      expect(yield* findPublishFailure(planPath, digest, effectsWith(refuseGh))).toEqual(
        new PublishInputError({
          message:
            `the plan ${planPath} has the digest ${editedDigest}, ` +
            `and the given digest is ${digest}; preview the plan again`,
        }),
      );
    }),
  );

  it.effect('refuses a plan with the given digest that is no JSON', () =>
    Effect.gen(function* () {
      const { planPath } = writePlan({}, {});
      const broken = '{"mode":';
      const brokenDigest = createHash('sha256').update(broken).digest('hex');

      writeFileSync(planPath, broken);

      expect(yield* findPublishFailure(planPath, brokenDigest, effectsWith(refuseGh))).toEqual(
        new PublishInputError({ message: `the plan ${planPath} is not JSON` }),
      );
    }),
  );

  it.effect('refuses a plan with the given digest whose document changed', () =>
    Effect.gen(function* () {
      const { planPath, documentPath, digest } = writePlan({ replies: [reply] }, gitHub);

      writeFileSync(documentPath, '{}');

      const { message } = yield* findPublishFailure(planPath, digest, effectsWith(refuseGh));

      expect(message).toMatch(/^the document .*feedback\.json has the digest /u);
    }),
  );

  it.effect.each([
    ['truncated JSON', Buffer.from('{"pullRequest":')],
    ['invalid UTF-8', Buffer.from([0x7b, 0xff, 0x7d])],
  ] as const)('reports document digest drift before parsing %s', ([_name, broken]) =>
    Effect.gen(function* () {
      const { planPath, documentPath, digest } = writePlan({}, gitHub);
      const named = readPlan(planPath).document.sha256;
      const editedDigest = createHash('sha256').update(broken).digest('hex');

      writeFileSync(documentPath, broken);

      expect(yield* findPublishFailure(planPath, digest, effectsWith(refuseGh))).toEqual(
        new PublishInputError({
          message: `the document ${documentPath} has the digest ${editedDigest}, and the plan names ${named}`,
        }),
      );
    }),
  );

  it.effect.each([
    [
      'has no version',
      { version: undefined },
      'plan has no version; write the plan again with version 2, ' +
        'and run fyr pr feedback publish <plan> --dry-run again',
    ],
    [
      'pushes and reruns',
      { push: '1'.repeat(40), reruns: [{ runId: 47_669_376_169, jobId: 146_144_666_842 }] },
      'plan.reruns cannot go with plan.push, because the push replaces the head that the jobs ran for',
    ],
  ] as const)(
    'refuses a plan that %s before it reads the document, gh or git',
    ([_name, changes, message]) =>
      Effect.gen(function* () {
        const { planPath, digest } = writePlan(changes, gitHub);
        const readPaths: string[] = [];

        const recordReads = (files: FileSystem.FileSystem): FileSystem.FileSystem => ({
          ...files,
          readFile: (path) => {
            readPaths.push(path);

            return files.readFile(path);
          },
        });

        const failure = yield* publishFeedback(planPath, digest, 'accepted').pipe(
          Effect.updateService(FileSystem.FileSystem, recordReads),
          Effect.provide(Lock.layer),
          withPublishFakes(effectsWith(refuseGh)),
          Effect.flip,
        );

        expect(failure).toEqual(new PublishInputError({ message }));
        expect(readPaths).toEqual([planPath]);
      }),
  );

  it.effect('refuses a document without a version before it runs gh or git', () =>
    Effect.gen(function* () {
      const { planPath, documentPath } = writePlan({ replies: [reply] }, gitHub);
      const plan = readPlan(planPath);
      const document = JSON.parse(readFileSync(documentPath, 'utf8')) as Record<string, unknown>;
      const documentText = JSON.stringify({ ...document, version: undefined });

      plan.document.sha256 = createHash('sha256').update(documentText).digest('hex');

      const planText = JSON.stringify(plan);
      const digest = createHash('sha256').update(planText).digest('hex');

      writeFileSync(documentPath, documentText);
      writeFileSync(planPath, planText);

      expect(yield* findPublishFailure(planPath, digest, effectsWith(refuseGh))).toEqual(
        new PublishInputError({
          message:
            'document has no version; ' +
            'run fyr pr feedback <pr> --json again, and write the plan from the new document',
        }),
      );
    }),
  );

  it.effect('stops with the drift, sends nothing and gives the lock back', () =>
    Effect.gen(function* () {
      const { repository, runGit } = makeHistory();
      const { planPath, digest } = writePlan({ replies: [reply] }, gitHub);
      const calls: string[][] = [];
      const runGh = makeFeedbackGh({ threads: [] }, calls);

      const result = yield* publishWithLock(planPath, digest, effectsWith(runGh, runGit));

      expect(result).toEqual({
        outcome: 'stopped',
        problems: [{ kind: 'drift', text: 'the thread thread-1 is gone' }],
      });

      expect(calls.filter((call) => !isReadCall(call))).toEqual([]);
      expect(readdirSync(findLockFolder(repository.folder))).toEqual([]);
    }),
  );

  it.effect('refuses another rerun without sending writes', () =>
    Effect.gen(function* () {
      const { repository, runGit } = makeHistory();
      const failedRun = { checks: [actionsCheckRun('Check', 'FAILURE')] };
      const reruns = [{ runId: 47_669_376_169, jobId: 146_144_666_842 }];
      const { planPath, digest } = writePlan({ reruns }, failedRun);
      const calls: string[][] = [];
      const runGh = makeFeedbackGh(failedRun, calls);

      const effects = effectsWith(runGh, runGit);

      const refusal = {
        outcome: 'stopped',
        problems: [
          {
            kind: 'refused',
            text: 'the run 47669376169 is at attempt 2 and can only be rerun once',
          },
        ],
      };

      expect(yield* previewWith(planPath, effects)).toEqual(refusal);
      expect(yield* publishWithLock(planPath, digest, effects)).toEqual(refusal);
      expect(calls.filter((call) => !isReadCall(call))).toEqual([]);
      expect(readdirSync(findLockFolder(repository.folder))).toEqual([]);
    }),
  );

  it.effect('holds the lock of the pull request while it checks the plan', () =>
    Effect.gen(function* () {
      const { repository, runGit } = makeHistory();
      const { planPath, digest } = writePlan({ replies: [reply] }, gitHub);
      const answers = makeFeedbackGh({ threads: [] });
      const locksDuringReads: string[][] = [];

      const runGh: RunGh = (ghArguments) => {
        locksDuringReads.push(readdirSync(findLockFolder(repository.folder)));

        return answers(ghArguments);
      };

      yield* publishWithLock(planPath, digest, effectsWith(runGh, runGit));

      expect(locksDuringReads.length).toBeGreaterThan(0);
      expect(new Set(locksDuringReads.flat())).toEqual(new Set([lockName]));
      expect(locksDuringReads).toEqual(locksDuringReads.map(() => [lockName]));
    }),
  );

  it.effect(
    'refuses while another process publishes on the pull request, and reads nothing of it',
    () =>
      Effect.gen(function* () {
        const { repository, runGit } = makeHistory();
        const { planPath, digest } = writePlan({ replies: [reply] }, gitHub);
        const lockFolder = findLockFolder(repository.folder);

        mkdirSync(lockFolder, { recursive: true });
        writeFileSync(join(lockFolder, lockName), '1');

        const failure = yield* findPublishFailure(planPath, digest, effectsWith(refuseGh, runGit));

        expect(failure).toEqual(
          new PublishLockError({
            message: `process 1 already publishes feedback on ${pullRequestUrl}`,
          }),
        );

        expect(readFileSync(join(lockFolder, lockName), 'utf8')).toBe('1');
      }),
  );
});
