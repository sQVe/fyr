import { describe, expect, test } from 'vitest';

import { head, pullRequestUrl } from '../../../../tests/pullRequestResponse.ts';
import type { BaselineThread } from './baseline.ts';
import { describePreview, describeProblems } from './preview.ts';

const thread: BaselineThread = {
  id: 'thread-1',
  path: 'src/cli.ts',
  line: 12,
  isResolved: false,
  comments: [],
};

const digest = 'd'.repeat(64);

describe('describePreview', () => {
  test('prints each write in full, in its order, and the digest of the plan last', () => {
    const text = describePreview({
      url: pullRequestUrl,
      mode: 'approved',
      digest,
      writes: [
        {
          kind: 'push',
          state: 'planned',
          isForcePush: true,
          push: {
            sha: 'a',
            url: 'https://github.com/sQVe/fyr',
            branch: 'b',
            gitArguments: [
              'push',
              '--no-follow-tags',
              '--no-recurse-submodules',
              'https://github.com/sQVe/fyr',
              'a:b',
            ],
          },
        },
        {
          kind: 'body',
          state: 'planned',
          from: 'Adds the read.\n\nCloses #1.',
          to: 'Adds both.\n\nCloses #1.',
        },
        {
          kind: 'rerun',
          state: 'already',
          check: { name: 'Check on Linux', runId: 47, jobId: 146, attempt: 2, headSha: head },
        },
        {
          kind: 'reply',
          state: 'planned',
          thread,
          body: 'Not worth changing.\n\nThe guide says so.',
        },
        {
          kind: 'summaryComment',
          state: 'already',
          body: 'Both points are fixed.',
          sources: { comments: [], reviews: [] },
        },
        { kind: 'resolve', state: 'planned', thread },
      ],
    });

    expect(text).toBe(
      [
        `Pull request: ${pullRequestUrl}`,
        'Mode: approved',
        'Push: planned force-push',
        '  git push --no-follow-tags --no-recurse-submodules https://github.com/sQVe/fyr a:b',
        'Body: planned',
        '  -Adds the read.',
        '  +Adds both.',
        '   ',
        '   Closes #1.',
        'Rerun: already run 47 job 146 Check on Linux',
        'Reply: planned thread-1 src/cli.ts:12',
        '  Not worth changing.',
        '  ',
        '  The guide says so.',
        'Summary comment: already',
        '  Both points are fixed.',
        'Resolve: planned thread-1 src/cli.ts:12',
        `Digest: ${digest}`,
        '',
      ].join('\n'),
    );
  });

  test('shows control characters in body diffs, replies and summaries', () => {
    const text = describePreview({
      url: pullRequestUrl,
      mode: 'approved',
      digest,
      writes: [
        {
          kind: 'body',
          state: 'planned',
          from: 'Before\r\n\tSame\t\u0000',
          to: 'After\u001b text\n\tSame\t\u0000',
        },
        { kind: 'reply', state: 'planned', thread, body: 'First\u0007\n\tSecond\u007f' },
        {
          kind: 'summaryComment',
          state: 'planned',
          body: 'Summary\u0085\u009f.',
          sources: { comments: [], reviews: [] },
        },
      ],
    });

    expect(text).toBe(
      [
        `Pull request: ${pullRequestUrl}`,
        'Mode: approved',
        'Body: planned',
        '  -Before\\u000d',
        '  +After\\u001b text',
        '   \tSame\t\\u0000',
        'Reply: planned thread-1 src/cli.ts:12',
        '  First\\u0007',
        '  \tSecond\\u007f',
        'Summary comment: planned',
        '  Summary\\u0085\\u009f.',
        `Digest: ${digest}`,
        '',
      ].join('\n'),
    );
  });

  test('names a push that only adds commits, and a thread on a file without a line', () => {
    const text = describePreview({
      url: pullRequestUrl,
      mode: 'validated',
      digest,
      writes: [
        {
          kind: 'push',
          state: 'already',
          isForcePush: false,
          push: { sha: 'a', url: 'u', branch: 'b', gitArguments: ['push', 'a:b'] },
        },
        { kind: 'resolve', state: 'already', thread: { ...thread, line: null } },
      ],
    });

    const lines = text.split('\n').slice(1, 5);

    expect(lines).toEqual([
      'Mode: validated',
      'Push: already fast-forward',
      '  git push a:b',
      'Resolve: already thread-1 src/cli.ts',
    ]);
  });

  test('keeps a thread path, a thread ID and a check name on their header line', () => {
    const forgedThread = { ...thread, id: 'thread-1\tX', path: 'x\nPush: planned force-push' };

    const text = describePreview({
      url: pullRequestUrl,
      mode: 'validated',
      digest,
      writes: [
        { kind: 'resolve', state: 'planned', thread: forgedThread },
        {
          kind: 'rerun',
          state: 'planned',
          check: {
            name: 'Lint\nResolve: planned',
            runId: 47,
            jobId: 146,
            attempt: 1,
            headSha: head,
          },
        },
      ],
    });

    const lines = text.split('\n').slice(2, 4);

    expect(lines).toEqual([
      'Resolve: planned thread-1\\u0009X x\\u000aPush: planned force-push:12',
      'Rerun: planned run 47 job 146 Lint\\u000aResolve: planned',
    ]);
  });

  test('prints a plan without a write with its digest', () => {
    const text = describePreview({ url: pullRequestUrl, mode: 'approved', digest, writes: [] });

    expect(text).toBe(`Pull request: ${pullRequestUrl}\nMode: approved\nDigest: ${digest}\n`);
  });
});

describe('describeProblems', () => {
  test('prints one line per problem, with its kind first', () => {
    const text = describeProblems([
      { kind: 'drift', text: 'the pull request is merged' },
      { kind: 'refused', text: 'a validated plan cannot post a summary comment' },
    ]);

    expect(text).toBe(
      'Drift: the pull request is merged\nRefused: a validated plan cannot post a summary comment\n',
    );
  });
});
