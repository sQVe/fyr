import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { refuseGit } from '../../../../tests/cliHarness.ts';
import { isPermissionCall, makeFeedbackGh } from '../../../../tests/feedbackGh.ts';
import type { FeedbackGitHub } from '../../../../tests/feedbackGh.ts';
import { makeHistory, readDocumentText } from '../../../../tests/feedbackPublish.ts';
import {
  account,
  actionsCheckRun,
  bot,
  page,
  reviewComment,
  reviewThread,
} from '../../../../tests/feedbackResponse.ts';
import { head } from '../../../../tests/pullRequestResponse.ts';
import { GhExitError } from '../gh/gh.ts';
import type { RunGh } from '../gh/gh.ts';
import { parseBaseline } from './feedbackBaseline.ts';
import type { PublishPlan } from './feedbackPlan.ts';
import { checkPlan } from './feedbackPreflight.ts';
import { planWrites } from './feedbackWrites.ts';
import type { PlannedWrites } from './feedbackWrites.ts';

type JsonRecord = Record<string, unknown>;

const validatedPlan: PublishPlan = {
  document: { path: '/tmp/feedback.json', sha256: 'a'.repeat(64) },
  mode: 'validated',
  push: undefined,
  body: undefined,
  reruns: [],
  replies: [],
  summaryComment: undefined,
  resolves: [],
};

const permissions = { sQVe: 'admin', octocat: 'write' };

const threadBy = (id: string, ...authors: (JsonRecord | null)[]): JsonRecord =>
  reviewThread(
    id,
    page(authors.map((author, index) => reviewComment(`${id}-comment-${index}`, author))),
  );

const readRefusals = (writes: PlannedWrites, runGh: RunGh, runGit = refuseGit): string[] => {
  const preflight = checkPlan(writes, { runGh, runGit });

  if (preflight.outcome === 'clear') {
    return [];
  }

  return preflight.problems
    .filter((problem) => problem.kind === 'refused')
    .map((problem) => problem.text);
};

// The refusals of a validated plan for a pull request that holds `gitHub`, also when it was judged.
const refuse = (
  planChanges: Partial<PublishPlan>,
  gitHub: FeedbackGitHub,
  runGit = refuseGit,
  runGh: RunGh = makeFeedbackGh({ permissions, ...gitHub }),
): string[] => {
  const baseline = parseBaseline(JSON.parse(readDocumentText(gitHub)));
  const writes = planWrites({ ...validatedPlan, ...planChanges }, baseline);

  return readRefusals(writes, runGh, runGit);
};

describe('findRefusals', () => {
  test('lets a fast-forward push with a fixed reply and its resolve pass', () => {
    const { runGit, head: pullRequestHead, fix } = makeHistory();

    const gitHub = {
      details: { headRefOid: pullRequestHead },
      threads: [threadBy('thread-1', bot('copilot'), account('octocat'), account('sQVe'))],
    };

    const plan = {
      push: fix,
      replies: [{ threadId: 'thread-1', body: `Fixed in \`${fix.slice(0, 7)}\`.` }],
      resolves: ['thread-1'],
    };

    expect(refuse(plan, gitHub, runGit)).toEqual([]);
  });

  test('lets a fork author resolve a thread after the planned reply landed', () => {
    const { runGit, head: pullRequestHead } = makeHistory();
    const details = { headRefOid: pullRequestHead };
    const threadId = 'thread-1';
    const body = `Fixed in \`${pullRequestHead}\`.`;
    const original = reviewComment('original', bot('copilot'));
    const landed = { ...reviewComment('landed', account('sQVe')), body };
    const before = { details, threads: [reviewThread(threadId, page([original]))] };
    const baseline = parseBaseline(JSON.parse(readDocumentText(before)));

    const writes = planWrites(
      { ...validatedPlan, replies: [{ threadId, body }], resolves: [threadId] },
      baseline,
    );

    const runGh = makeFeedbackGh({
      details,
      threads: [reviewThread(threadId, page([original, landed]))],
      permissions: { sQVe: 'read' },
    });

    expect(checkPlan(writes, { runGh, runGit })).toMatchObject({
      outcome: 'clear',
      writes: [
        { kind: 'reply', state: 'already' },
        { kind: 'resolve', state: 'planned' },
      ],
    });
  });

  test('checks every original commenter after the planned reply landed', () => {
    const { runGit, head: pullRequestHead } = makeHistory();
    const details = { headRefOid: pullRequestHead };
    const threadId = 'thread-1';
    const body = `Fixed in \`${pullRequestHead}\`.`;

    const original = [
      reviewComment('first', bot('copilot')),
      reviewComment('second', account('mallory')),
    ];

    const landed = { ...reviewComment('landed', account('sQVe')), body };
    const before = { details, threads: [reviewThread(threadId, page(original))] };
    const plan = { replies: [{ threadId, body }], resolves: [threadId] };

    const runGh = makeFeedbackGh({
      details,
      threads: [reviewThread(threadId, page([...original, landed]))],
      permissions: { mallory: 'read', sQVe: 'read' },
    });

    expect(refuse(plan, before, runGit, runGh)).toEqual([
      'the thread thread-1 holds a comment by mallory, whose kind is other',
    ]);
  });

  test('lets a plan with no write pass', () => {
    expect(refuse({}, {})).toEqual([]);
  });

  test('refuses a second rerun of a failing job', () => {
    const gitHub = { checks: [actionsCheckRun('Check', 'FAILURE')] };
    const reruns = [{ runId: 47_669_376_169, jobId: 146_144_666_842 }];

    expect(refuse({ reruns }, gitHub)).toEqual([
      'the run 47669376169 is at attempt 2 and can only be rerun once',
    ]);
  });

  test.each<[string, JsonRecord, string]>([
    [
      'someone else',
      { author: { login: 'octocat' } },
      'the pull request is by octocat, and the signed-in account is sQVe',
    ],
    [
      'a deleted account',
      { author: null },
      'the pull request is by a deleted account, and the signed-in account is sQVe',
    ],
  ])('refuses a pull request by %s', (_name, details, refusal) => {
    expect(refuse({}, { details })).toEqual([refusal]);
  });

  test('refuses an edit of the body and a summary comment', () => {
    expect(refuse({ body: 'New body.', summaryComment: 'Both points are fixed.' }, {})).toEqual([
      'a validated plan cannot edit the body of the pull request',
      'a validated plan cannot post a summary comment',
    ]);
  });

  test('lets a plan resolve each of two threads that it answers', () => {
    const gitHub = { threads: [threadBy('thread-1', bot('copilot')), threadBy('thread-2')] };
    const { runGit, head: pullRequestHead } = makeHistory();
    const body = `Fixed in \`${pullRequestHead}\`.`;

    const plan = {
      replies: [
        { threadId: 'thread-1', body },
        { threadId: 'thread-2', body },
      ],
      resolves: ['thread-1', 'thread-2'],
    };

    const refusals = refuse(plan, { ...gitHub, details: { headRefOid: pullRequestHead } }, runGit);

    expect(refusals).toEqual([]);
  });

  test('refuses to resolve a thread that the plan does not answer', () => {
    const gitHub = { threads: [threadBy('thread-1', bot('copilot')), threadBy('thread-2')] };
    const { runGit, head: pullRequestHead } = makeHistory();

    const plan = {
      replies: [{ threadId: 'thread-1', body: `Fixed in \`${pullRequestHead}\`.` }],
      resolves: ['thread-1', 'thread-2'],
    };

    const refusals = refuse(plan, { ...gitHub, details: { headRefOid: pullRequestHead } }, runGit);

    expect(refusals).toEqual([
      'a validated plan resolves the thread thread-2 only with a reply in it',
    ]);
  });
});

describe('findRefusals, for a push', () => {
  test('refuses a push that is no fast-forward, and reads no path of it', () => {
    const { repository, runGit, head: pullRequestHead } = makeHistory();

    repository.runGit(['switch', '--quiet', 'rebased']);

    const rewritten = repository.commit('package.json', '{}\n', 'add a manifest');
    const gitHub = { details: { headRefOid: pullRequestHead } };

    expect(refuse({ push: rewritten }, gitHub, runGit)).toEqual([
      `the push of ${rewritten} is not a fast-forward of the head ${pullRequestHead}`,
    ]);
  });

  test('refuses each pushed commit that touches a guarded path, by both paths of a rename', () => {
    const { repository, runGit, head: pullRequestHead } = makeHistory();

    mkdirSync(join(repository.folder, '.github/workflows'), { recursive: true });

    const workflow = repository.commit('.github/workflows/ci.yml', 'on: push\n', 'add a workflow');

    repository.runGit(['mv', 'two.txt', 'package.json']);
    repository.runGit(['commit', '--quiet', '-m', 'rename to a manifest']);

    const renamedTo = repository.head();

    repository.runGit(['mv', 'package.json', 'three.txt']);
    repository.runGit(['commit', '--quiet', '-m', 'rename from a manifest']);

    const renamedFrom = repository.head();
    const last = repository.commit('four.txt', 'four\n', 'add four');
    const gitHub = { details: { headRefOid: pullRequestHead } };

    expect(refuse({ push: last }, gitHub, runGit)).toEqual([
      `the commit ${workflow} touches .github/workflows/ci.yml, which is a workflow`,
      `the commit ${renamedTo} touches package.json, which is a dependency manifest`,
      `the commit ${renamedFrom} touches package.json, which is a dependency manifest`,
    ]);
  });

  test('reads no commit that the head of the document already holds', () => {
    const { repository, runGit } = makeHistory();

    repository.runGit(['switch', '--quiet', '--detach', 'HEAD']);

    const manifest = repository.commit('package.json', '{}\n', 'add a manifest');
    const fix = repository.commit('five.txt', 'five\n', 'add five');
    const gitHub = { details: { headRefOid: manifest } };

    expect(refuse({ push: fix }, gitHub, runGit)).toEqual([]);
  });
});

describe('findRefusals, for a reply', () => {
  const thread = threadBy('thread-1', bot('copilot'));

  const refuseReply = (body: string, pushes = false): string[] => {
    const { runGit, head: pullRequestHead, fix, rebasedHead } = makeHistory();
    const gitHub = { details: { headRefOid: pullRequestHead }, threads: [thread] };

    const text = body
      .replace('<head>', pullRequestHead)
      .replace('<fix>', fix)
      .replace('<short fix>', fix.slice(0, 7))
      .replace('<rebased>', rebasedHead);

    const plan = {
      push: pushes ? fix : undefined,
      replies: [{ threadId: 'thread-1', body: text }],
    };

    return refuse(plan, gitHub, runGit).map((refusal) =>
      refusal
        .replace(pullRequestHead, '<head>')
        .replace(fix, '<fix>')
        .replace(rebasedHead, '<rebased>'),
    );
  };

  test('refuses a hex branch name that does not match the SHA of its commit', () => {
    const { repository, runGit, head: pullRequestHead } = makeHistory();

    repository.runGit(['branch', 'deadbeef', pullRequestHead]);

    const gitHub = { details: { headRefOid: pullRequestHead }, threads: [thread] };
    const plan = { replies: [{ threadId: 'thread-1', body: 'Fixed in `deadbeef`.' }] };

    expect(refuse(plan, gitHub, runGit)).toEqual([
      'the reply in the thread thread-1 names deadbeef, which is not the SHA of the resolved commit',
    ]);
  });

  const wrongShape = 'the reply in the thread thread-1 is not "Fixed in `<sha>`."';

  test.each([
    ['Fixed in `<head>`.', false],
    ['Fixed in `<fix>`.', true],
    ['Fixed in `<short fix>`.', true],
    ['Fixed in `<head>`.', true],
  ])('lets %s pass when the plan pushes: %s', (body, pushes) => {
    expect(refuseReply(body, pushes)).toEqual([]);
  });

  test.each([
    ['Fixed in <head>.', wrongShape],
    ['Fixed in `<head>`', wrongShape],
    ['Fixed in `<head>`. It also drops the cache.', wrongShape],
    ['Now fixed in `<head>`.', wrongShape],
    ['Fixed in `main`.', wrongShape],
    ['Fixed in `abc123`.', wrongShape],
    ['Not worth changing.', wrongShape],
    [
      'Fixed in `1111111`.',
      'the reply in the thread thread-1 names 1111111, which is no commit in this repository',
    ],
    [
      'Fixed in `<rebased>`.',
      'the reply in the thread thread-1 names <rebased>, which is not on the head <head>',
    ],
    [
      'Fixed in `<fix>`.',
      'the reply in the thread thread-1 names <fix>, which is not on the head <head>',
    ],
  ])('refuses the reply %s', (body, refusal) => {
    expect(refuseReply(body)).toEqual([refusal]);
  });
});

const answer = (threadId: string) => ({ threadId, body: 'Not a fixed reply.' });

const shape = (threadId: string): string =>
  `the reply in the thread ${threadId} is not "Fixed in \`<sha>\`."`;

describe('findRefusals, for the commenters of an answered thread', () => {
  const runGit = refuseGit;
  const pullRequestHead = head;

  test.each<[string, JsonRecord | null, Record<string, string>, string]>([
    ['a login with read access', account('mallory'), {}, 'mallory, whose kind is other'],
    [
      'a login with triage access',
      account('mallory'),
      { mallory: 'triage' },
      'mallory, whose kind is other',
    ],
    ['a deleted account', null, {}, 'a deleted account, whose kind is other'],
  ])('refuses a thread with a comment by %s', (_name, author, extraPermissions, end) => {
    const gitHub = {
      details: { headRefOid: pullRequestHead },
      threads: [threadBy('thread-1', account('octocat'), author, bot('copilot'))],
      permissions: { ...permissions, ...extraPermissions },
    };

    expect(refuse({ replies: [answer('thread-1')] }, gitHub, runGit)).toEqual([
      shape('thread-1'),
      `the thread thread-1 holds a comment by ${end}`,
    ]);
  });

  test('refuses a thread whose commenter has a permission that GitHub hides', () => {
    const gitHub = { threads: [threadBy('thread-1', account('octocat'))] };
    const answers = makeFeedbackGh(gitHub);

    const runGh: RunGh = (ghArguments) => {
      if (isPermissionCall(ghArguments)) {
        throw new GhExitError(
          'gh: Must have push access to view collaborator permission. (HTTP 403)',
          1,
        );
      }

      return answers(ghArguments);
    };

    expect(refuse({ replies: [answer('thread-1')] }, gitHub, runGit, runGh)).toEqual([
      shape('thread-1'),
      'the thread thread-1 holds a comment by octocat, whose kind is unknown',
    ]);
  });

  test('names a commenter once for a thread, and asks only about answered threads', () => {
    const calls: string[][] = [];

    const gitHub = {
      threads: [
        threadBy('thread-1', account('mallory'), account('mallory'), account('octocat')),
        threadBy('thread-2', account('eve')),
        threadBy('thread-3', account('mallory')),
      ],
    };

    const runGh = makeFeedbackGh({ permissions, ...gitHub }, calls);
    const plan = { replies: [answer('thread-1'), answer('thread-3')] };

    expect(refuse(plan, gitHub, runGit, runGh)).toEqual([
      shape('thread-1'),
      shape('thread-3'),
      'the thread thread-1 holds a comment by mallory, whose kind is other',
      'the thread thread-3 holds a comment by mallory, whose kind is other',
    ]);

    const asked = calls.filter(isPermissionCall).map((call) => call[1]);

    expect(asked).toEqual([
      'repos/sQVe/fyr/collaborators/mallory/permission',
      'repos/sQVe/fyr/collaborators/octocat/permission',
    ]);
  });

  test('reads the commenters of the answered thread, not those of the first thread', () => {
    const gitHub = {
      threads: [threadBy('thread-1', bot('copilot')), threadBy('thread-2', account('eve'))],
    };

    expect(refuse({ replies: [answer('thread-2')] }, gitHub, runGit)).toEqual([
      shape('thread-2'),
      'the thread thread-2 holds a comment by eve, whose kind is other',
    ]);
  });

  test('skips a thread that is gone, which the drift names', () => {
    const before = { threads: [threadBy('thread-1', account('mallory'))] };
    const baseline = parseBaseline(JSON.parse(readDocumentText(before)));
    const writes = planWrites({ ...validatedPlan, replies: [answer('thread-1')] }, baseline);
    const runGh = makeFeedbackGh({ threads: [] });

    expect(readRefusals(writes, runGh, runGit)).toEqual([shape('thread-1')]);
  });
});
