import { describe, expect, test } from 'vitest';

import {
  earlierHead,
  head,
  pullRequestId,
  pullRequestUrl,
} from '../../../../tests/pullRequestResponse.ts';
import type { Baseline, BaselineThread } from './baseline.ts';
import type { PublishPlan } from './plan.ts';
import { planWrites } from './writes.ts';

const pushedHead = '1'.repeat(40);

const thread = (id: string): BaselineThread => ({
  id,
  path: 'src/cli.ts',
  line: 12,
  isResolved: false,
  comments: [{ id: `comment-of-${id}`, body: 'A point.', lastEditedAt: null }],
});

const check = { name: 'Check', runId: 47, jobId: 146, attempt: 1, headSha: head };

const comment = { id: 'comment-4', body: 'Body of comment-4', lastEditedAt: null };

const baseline: Baseline = {
  pullRequest: {
    number: 30,
    id: pullRequestId,
    url: pullRequestUrl,
    headRefName: 'feat/read',
    headRefOid: head,
    headRepositoryUrl: 'https://github.com/sQVe/fyr',
    body: 'Adds the read.',
  },
  threads: [thread('thread-1'), thread('thread-2')],
  comments: [comment],
  reviews: [],
  checks: [check, { ...check, name: 'Lint', runId: 48, jobId: 147 }],
};

const emptyPlan: PublishPlan = {
  document: { path: '/tmp/feedback.json', sha256: 'a'.repeat(64) },
  mode: 'approved',
  push: undefined,
  body: undefined,
  reruns: [],
  replies: [],
  summaryComment: undefined,
  resolves: [],
};

describe('planWrites', () => {
  test('pairs each write of a plan with its target in the document', () => {
    const writes = planWrites(
      {
        ...emptyPlan,
        mode: 'validated',
        push: pushedHead,
        body: 'Adds the read and the publish.',
        replies: [{ threadId: 'thread-2', body: 'Fixed in `1111111`.' }],
        summaryComment: 'Both points are fixed.',
        resolves: ['thread-2', 'thread-1'],
      },
      baseline,
    );

    expect(writes).toEqual({
      mode: 'validated',
      pullRequest: baseline.pullRequest,
      push: {
        sha: pushedHead,
        url: 'https://github.com/sQVe/fyr',
        branch: 'feat/read',
        gitArguments: [
          'push',
          '--no-follow-tags',
          '--no-recurse-submodules',
          `--force-with-lease=refs/heads/feat/read:${head}`,
          'https://github.com/sQVe/fyr',
          `${pushedHead}:refs/heads/feat/read`,
        ],
      },
      body: 'Adds the read and the publish.',
      reruns: [],
      replies: [{ thread: thread('thread-2'), body: 'Fixed in `1111111`.' }],
      summaryComment: {
        body: 'Both points are fixed.',
        sources: { comments: [comment], reviews: [] },
      },
      resolves: [thread('thread-2'), thread('thread-1')],
    });
  });

  test('pairs a rerun with the failing check of its run and job', () => {
    const writes = planWrites({ ...emptyPlan, reruns: [{ runId: 48, jobId: 147 }] }, baseline);

    expect(writes).toEqual({
      mode: 'approved',
      pullRequest: baseline.pullRequest,
      push: undefined,
      body: undefined,
      reruns: [{ ...check, name: 'Lint', runId: 48, jobId: 147 }],
      replies: [],
      summaryComment: undefined,
      resolves: [],
    });
  });

  test.each<[string, Partial<PublishPlan>, Partial<Baseline['pullRequest']>, string]>([
    [
      'pushes to a head repository that is gone',
      { push: pushedHead },
      { headRepositoryUrl: null },
      'plan.push cannot go out, because the document names no head repository',
    ],
    [
      'pushes the head that is already there',
      { push: head },
      {},
      `plan.push is ${head}, which is the head in the document already`,
    ],
    [
      'reruns a job and pushes a new head',
      { push: pushedHead, reruns: [{ runId: 47, jobId: 146 }] },
      {},
      'plan.reruns cannot go with plan.push, because the push replaces the head that the jobs ran for',
    ],
    [
      'reruns a job of another run',
      { reruns: [{ runId: 48, jobId: 146 }] },
      {},
      'plan.reruns[0] names the run 48 and the job 146, which is no failing GitHub Actions check in the document',
    ],
    [
      'reruns a job that is no failing check',
      {
        reruns: [
          { runId: 47, jobId: 146 },
          { runId: 48, jobId: 999 },
        ],
      },
      {},
      'plan.reruns[1] names the run 48 and the job 999, which is no failing GitHub Actions check in the document',
    ],
    [
      'reruns a job that ran for an earlier head',
      { reruns: [{ runId: 47, jobId: 146 }] },
      { headRefOid: earlierHead },
      `plan.reruns[0] names a job that ran for ${head}, and the head in the document is ${earlierHead}`,
    ],
    [
      'answers a thread that the document lacks',
      {
        replies: [
          { threadId: 'thread-1', body: 'x' },
          { threadId: 'thread-9', body: 'y' },
        ],
      },
      {},
      'plan.replies[1] answers the thread thread-9, which the document does not hold',
    ],
    [
      'resolves a thread that the document lacks',
      { resolves: ['thread-9'] },
      {},
      'plan.resolves[0] names the thread thread-9, which the document does not hold',
    ],
  ])('refuses a plan that %s', (_name, planChanges, pullRequestChanges, message) => {
    const changed = {
      ...baseline,
      pullRequest: { ...baseline.pullRequest, ...pullRequestChanges },
    };

    expect(() => planWrites({ ...emptyPlan, ...planChanges }, changed)).toThrow(new Error(message));
  });
});
