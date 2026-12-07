import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { refuseGh, refuseGit } from '../../../../tests/cliHarness.ts';
import { makeFeedbackGh } from '../../../../tests/feedbackGh.ts';
import type { FeedbackGitHub } from '../../../../tests/feedbackGh.ts';
import { isReadCall, makeHistory, writePlan } from '../../../../tests/feedbackPublish.ts';
import {
  account,
  actionsCheckRun,
  page,
  reviewComment,
  reviewThread,
} from '../../../../tests/feedbackResponse.ts';
import {
  earlierHead,
  head,
  pullRequestId,
  pullRequestUrl,
} from '../../../../tests/pullRequestResponse.ts';
import { storeFiles } from '../../../../tests/storeFiles.ts';
import type { RunGit } from '../../git.ts';
import type { RunGh } from '../gh/gh.ts';
import { previewPublish, publishFeedback } from './feedbackPublish.ts';

interface SavedPlan {
  document: { path: string; sha256: string };
}

const readFile = (path: string): Uint8Array => readFileSync(path);

const effectsWith = (runGh: RunGh, runGit: RunGit = refuseGit) => ({
  runGh,
  runGit,
  readFile,
  files: storeFiles,
});

const thread = reviewThread('thread-1', page([reviewComment('comment-1', account('mallory'))]));
const reply = { threadId: 'thread-1', body: 'Not worth changing.' };
const lockName = `${pullRequestId}.lock`;

const findLockFolder = (repositoryFolder: string): string =>
  join(repositoryFolder, '.git/fyr/pr-feedback');

const readPlan = (planPath: string): SavedPlan =>
  JSON.parse(readFileSync(planPath, 'utf8')) as SavedPlan;

describe('previewPublish', () => {
  test('gives the writes of a plan whose targets hold, with the digest of the plan file', () => {
    const gitHub = { threads: [thread] };
    const { planPath, digest } = writePlan({ replies: [reply], body: 'New body.' }, gitHub);

    const preview = previewPublish(planPath, effectsWith(makeFeedbackGh(gitHub)));

    expect(preview).toMatchObject({
      outcome: 'clear',
      url: pullRequestUrl,
      mode: 'approved',
      digest,
      writes: [
        { kind: 'body', state: 'planned', from: 'Adds the read.', to: 'New body.' },
        { kind: 'reply', state: 'planned', body: 'Not worth changing.' },
      ],
    });
  });

  test('gives another digest after any change to the plan file', () => {
    const { planPath, digest } = writePlan({}, {});

    writeFileSync(planPath, `${readFileSync(planPath, 'utf8')}\n`);

    const preview = previewPublish(planPath, effectsWith(makeFeedbackGh({})));

    expect(preview).toMatchObject({ outcome: 'clear' });
    expect(preview).not.toMatchObject({ digest });
  });

  test('stops with the drift when a target changed since the document was read', () => {
    const { planPath } = writePlan({ replies: [reply] }, { threads: [thread] });
    const after = { threads: [thread], details: { headRefOid: earlierHead } };

    expect(previewPublish(planPath, effectsWith(makeFeedbackGh(after)))).toEqual({
      outcome: 'stopped',
      problems: [
        { kind: 'drift', text: `the head is ${earlierHead}, and the document has ${head}` },
      ],
    });
  });

  test('stops a validated plan that answers a commenter without write access', () => {
    const gitHub = { threads: [thread] };
    const { runGit, head: pullRequestHead } = makeHistory();
    const fixed = { threadId: 'thread-1', body: `Fixed in \`${pullRequestHead}\`.` };
    const details = { headRefOid: pullRequestHead };

    const { planPath } = writePlan({ mode: 'validated', replies: [fixed] }, { ...gitHub, details });

    expect(
      previewPublish(planPath, effectsWith(makeFeedbackGh({ ...gitHub, details }), runGit)),
    ).toEqual({
      outcome: 'stopped',
      problems: [
        {
          kind: 'refused',
          text: 'the thread thread-1 holds a comment by mallory, whose kind is other',
        },
      ],
    });
  });

  test('refuses a document that changed after the plan named its digest', () => {
    const { planPath, documentPath } = writePlan({}, {});
    const named = readPlan(planPath).document.sha256;

    writeFileSync(documentPath, '{}');

    expect(() => previewPublish(planPath, effectsWith(refuseGh))).toThrow(
      new Error(
        `the document ${documentPath} has the digest ` +
          '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a, ' +
          `and the plan names ${named}`,
      ),
    );
  });

  test.each([
    ['is no JSON', Buffer.from('{"mode":'), 'is not JSON'],
    ['is no UTF-8 text', Buffer.from([0x7b, 0xff, 0x7d]), 'is not UTF-8 text'],
  ])('refuses a plan file that %s', (_name, content, problem) => {
    const { planPath } = writePlan({}, {});

    writeFileSync(planPath, content);

    expect(() => previewPublish(planPath, effectsWith(refuseGh))).toThrow(
      new Error(`the plan ${planPath} ${problem}`),
    );
  });

  test('refuses a plan that its document cannot carry, before it reads the pull request', () => {
    const { planPath } = writePlan({ resolves: ['thread-9'] }, {});

    expect(() => previewPublish(planPath, effectsWith(refuseGh))).toThrow(
      new Error('plan.resolves[0] names the thread thread-9, which the document does not hold'),
    );
  });

  test('passes on the failure to read a plan file that does not exist', () => {
    expect(() => previewPublish('/nonexistent/plan.json', effectsWith(refuseGh))).toThrow(
      /^ENOENT: no such file or directory, open '\/nonexistent\/plan.json'$/u,
    );
  });

  test('refuses a document file that is no JSON', () => {
    const { planPath, documentPath } = writePlan({}, {});
    const plan = readPlan(planPath);
    const broken = '{"pullRequest":';

    writeFileSync(documentPath, broken);
    plan.document.sha256 = createHash('sha256').update(broken).digest('hex');
    writeFileSync(planPath, JSON.stringify(plan));

    expect(() => previewPublish(planPath, effectsWith(refuseGh))).toThrow(
      new Error(`the document ${documentPath} is not JSON`),
    );
  });
});

describe('publishFeedback', () => {
  const gitHub: FeedbackGitHub = { threads: [thread] };

  test('refuses a plan whose digest is not the given one, before it reads anything else', () => {
    const { planPath, documentPath, digest } = writePlan({ replies: [reply] }, gitHub);
    const edited = readFileSync(planPath, 'utf8').replace('Not worth changing.', 'Wrong.');

    writeFileSync(planPath, edited);
    writeFileSync(documentPath, '{}');

    expect(() => publishFeedback(planPath, digest, effectsWith(refuseGh))).toThrow(
      /^the plan .*plan\.json has the digest [0-9a-f]{64}, and the given digest is [0-9a-f]{64}; preview the plan again$/u,
    );
  });

  test('reports the digest mismatch when the edited plan is invalid JSON', () => {
    const { planPath, digest } = writePlan({}, {});
    const broken = '{"mode":';
    const editedDigest = createHash('sha256').update(broken).digest('hex');

    writeFileSync(planPath, broken);

    expect(() => publishFeedback(planPath, digest, effectsWith(refuseGh))).toThrow(
      new Error(
        `the plan ${planPath} has the digest ${editedDigest}, and the given digest is ${digest}; ` +
          'preview the plan again',
      ),
    );
  });

  test('refuses a plan with the given digest whose document changed', () => {
    const { planPath, documentPath, digest } = writePlan({ replies: [reply] }, gitHub);

    writeFileSync(documentPath, '{}');

    expect(() => publishFeedback(planPath, digest, effectsWith(refuseGh))).toThrow(
      /^the document .*feedback\.json has the digest /u,
    );
  });

  test.each([
    ['truncated JSON', Buffer.from('{"pullRequest":')],
    ['invalid UTF-8', Buffer.from([0x7b, 0xff, 0x7d])],
  ])('reports document digest drift before parsing %s', (_name, broken) => {
    const { planPath, documentPath, digest } = writePlan({}, gitHub);
    const named = readPlan(planPath).document.sha256;
    const editedDigest = createHash('sha256').update(broken).digest('hex');

    writeFileSync(documentPath, broken);

    expect(() => publishFeedback(planPath, digest, effectsWith(refuseGh))).toThrow(
      new Error(
        `the document ${documentPath} has the digest ${editedDigest}, and the plan names ${named}`,
      ),
    );
  });

  test('stops with the drift, sends nothing and gives the lock back', () => {
    const { repository, runGit } = makeHistory();
    const { planPath, digest } = writePlan({ replies: [reply] }, gitHub);
    const calls: string[][] = [];
    const runGh = makeFeedbackGh({ threads: [] }, calls);

    const result = publishFeedback(planPath, digest, effectsWith(runGh, runGit));

    expect(result).toEqual({
      outcome: 'stopped',
      problems: [{ kind: 'drift', text: 'the thread thread-1 is gone' }],
    });

    expect(calls.filter((call) => !isReadCall(call))).toEqual([]);
    expect(readdirSync(findLockFolder(repository.folder))).toEqual([]);
  });

  test('refuses another rerun in approved mode without sending writes', () => {
    const { repository, runGit } = makeHistory();
    const failedRun = { checks: [actionsCheckRun('Check', 'FAILURE')] };
    const reruns = [{ runId: 47_669_376_169, jobId: 146_144_666_842 }];
    const { planPath, digest } = writePlan({ mode: 'approved', reruns }, failedRun);
    const calls: string[][] = [];
    const runGh = makeFeedbackGh(failedRun, calls);

    const effects = effectsWith(runGh, runGit);

    const refusal = {
      outcome: 'stopped',
      problems: [
        { kind: 'refused', text: 'the run 47669376169 is at attempt 2 and can only be rerun once' },
      ],
    };

    expect(previewPublish(planPath, effects)).toEqual(refusal);
    expect(publishFeedback(planPath, digest, effects)).toEqual(refusal);
    expect(calls.filter((call) => !isReadCall(call))).toEqual([]);
    expect(readdirSync(findLockFolder(repository.folder))).toEqual([]);
  });

  test('holds the lock of the pull request while it checks the plan', () => {
    const { repository, runGit } = makeHistory();
    const { planPath, digest } = writePlan({ replies: [reply] }, gitHub);
    const answers = makeFeedbackGh({ threads: [] });
    const locksDuringReads: string[][] = [];

    const runGh: RunGh = (ghArguments) => {
      locksDuringReads.push(readdirSync(findLockFolder(repository.folder)));

      return answers(ghArguments);
    };

    publishFeedback(planPath, digest, effectsWith(runGh, runGit));

    expect(locksDuringReads.length).toBeGreaterThan(0);
    expect(new Set(locksDuringReads.flat())).toEqual(new Set([lockName]));
    expect(locksDuringReads).toEqual(locksDuringReads.map(() => [lockName]));
  });

  test('refuses while another process publishes on the pull request, and reads nothing of it', () => {
    const { repository, runGit } = makeHistory();
    const { planPath, digest } = writePlan({ replies: [reply] }, gitHub);
    const lockFolder = findLockFolder(repository.folder);

    mkdirSync(lockFolder, { recursive: true });
    writeFileSync(join(lockFolder, lockName), '1');

    expect(() => publishFeedback(planPath, digest, effectsWith(refuseGh, runGit))).toThrow(
      new Error(`process 1 already publishes feedback on ${pullRequestUrl}`),
    );

    expect(readFileSync(join(lockFolder, lockName), 'utf8')).toBe('1');
  });

  test('says that it cannot send yet for a plan whose targets hold, and sends nothing', () => {
    const { repository, runGit, head: pullRequestHead, fix } = makeHistory();
    const live = { ...gitHub, details: { headRefOid: pullRequestHead } };
    const { planPath, digest } = writePlan({ push: fix, replies: [reply] }, live);
    const ghCalls: string[][] = [];
    const gitCalls: string[][] = [];

    const recordGit: RunGit = (gitArguments) => {
      gitCalls.push(gitArguments);

      return runGit(gitArguments);
    };

    const publish = () =>
      publishFeedback(planPath, digest, effectsWith(makeFeedbackGh(live, ghCalls), recordGit));

    expect(publish).toThrow(
      new Error(
        'this version of fyr checks a plan and cannot send its writes yet; it sent nothing',
      ),
    );

    expect(ghCalls.length).toBeGreaterThan(0);
    expect(ghCalls.filter((call) => !isReadCall(call))).toEqual([]);
    expect(gitCalls.filter((call) => call.includes('push'))).toEqual([]);
    expect(existsSync(join(findLockFolder(repository.folder), lockName))).toBe(false);
  });
});
