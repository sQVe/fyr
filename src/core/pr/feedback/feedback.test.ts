import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { isPermissionCall, isRunsCall, makeFeedbackGh } from '../../../../tests/feedbackGh.ts';
import type { FeedbackGitHub } from '../../../../tests/feedbackGh.ts';
import { readWithLogs } from '../../../../tests/feedbackLogs.ts';
import {
  account,
  actionsCheckRun,
  appCheckRun,
  bot,
  conversationComment,
  page,
  reviewComment,
  reviewSummary,
  reviewThread,
} from '../../../../tests/feedbackResponse.ts';
import { withGh } from '../../../../tests/ghService.ts';
import {
  baseHead,
  baseTarget,
  checkRun,
  connection,
  earlierHead,
  head,
  pullRequestId,
  pullRequestUrl,
  thread as threadNode,
  upToDateRule,
} from '../../../../tests/pullRequestResponse.ts';
import { readFeedback } from './feedback.ts';

const read = (gitHub: FeedbackGitHub, calls: string[][] = []) =>
  readWithLogs((temporaryFolder) => readFeedback(30, temporaryFolder)).pipe(
    withGh(makeFeedbackGh(gitHub, calls)),
    Effect.map((reading) => reading.value),
  );

const baseWithRules = (...rules: Record<string, unknown>[]) => ({
  target: baseTarget,
  branchProtectionRule: null,
  rules: connection(rules),
});

// The verdict read refuses a pull request whose threads have a second page.
const refusedVerdict = { reviewThreads: connection([threadNode(false)], true) };

describe('readFeedback', () => {
  it.effect(
    'builds one document with the pull request, its discussion and its failing checks',
    () =>
      Effect.gen(function* () {
        const reply = { ...reviewComment('comment-2', account('sQVe')), lastEditedAt: 'edit-time' };

        const document = yield* read({
          threads: [
            reviewThread('thread-1', page([reviewComment('comment-1', bot('copilot')), reply])),
          ],
          reviews: [reviewSummary('review-1', account('octocat'), 'Two points.')],
          comments: [conversationComment('comment-3', account('octocat'))],
          checks: [appCheckRun('Scan', 'FAILURE')],
          permissions: { sQVe: 'admin', octocat: 'write' },
        });

        expect(document).toEqual({
          version: 3,
          pullRequest: {
            number: 30,
            id: pullRequestId,
            url: pullRequestUrl,
            state: 'open',
            isDraft: false,
            author: 'sQVe',
            viewer: 'sQVe',
            baseRefName: 'main',
            baseHead,
            headRefName: 'feat/read',
            headRefOid: head,
            headRepositoryUrl: 'https://github.com/sQVe/fyr',
            isCrossRepository: false,
            mergeable: 'MERGEABLE',
            mergeState: 'CLEAN',
            rebase: 'none',
            checks: 'passed',
            body: 'Adds the read.',
          },
          threads: [
            {
              id: 'thread-1',
              path: 'src/cli.ts',
              line: 12,
              isResolved: false,
              isOutdated: false,
              lastCommentAuthor: 'sQVe',
              comments: [
                {
                  id: 'comment-1',
                  author: 'copilot',
                  authorKind: 'bot',
                  body: 'Body of comment-1',
                  createdAt: '2026-12-06T07:53:15Z',
                  lastEditedAt: null,
                },
                {
                  id: 'comment-2',
                  author: 'sQVe',
                  authorKind: 'admin',
                  body: 'Body of comment-2',
                  createdAt: '2026-12-06T07:53:15Z',
                  lastEditedAt: 'edit-time',
                },
              ],
            },
          ],
          reviews: [
            {
              id: 'review-1',
              author: 'octocat',
              authorKind: 'write',
              state: 'COMMENTED',
              body: 'Two points.',
              lastEditedAt: null,
            },
          ],
          comments: [
            { id: 'comment-3', author: 'octocat', body: 'Body of comment-3', lastEditedAt: null },
          ],
          failingChecks: [{ kind: 'other', name: 'Scan', link: 'https://checks.example/Scan' }],
          ready: true,
          blockers: [],
        });
      }),
  );

  it.effect('names each blocker of a pull request that is not ready to merge', () =>
    Effect.gen(function* () {
      const document = yield* read({
        pullRequest: {
          mergeable: 'CONFLICTING',
          mergeStateStatus: 'DIRTY',
          statusCheckRollup: {
            contexts: connection([
              checkRun('Check', 'COMPLETED', 'FAILURE', { isRequired: true }),
              checkRun('review / OCR review', 'COMPLETED', 'SUCCESS', { isRequired: true }),
            ]),
          },
        },
      });

      expect(document.pullRequest.mergeState).toBe('DIRTY');
      expect(document.ready).toBe(false);
      expect(document.blockers).toEqual(['check failed: Check', 'merge state is DIRTY']);
    }),
  );

  it.effect('is ready when no rule asks to update a branch that is behind its base', () =>
    Effect.gen(function* () {
      const document = yield* read({ pullRequest: { mergeStateStatus: 'BEHIND' } });

      expect(document.ready).toBe(true);
      expect(document.blockers).toEqual([]);
    }),
  );

  it.effect('keeps the document when the verdict read refuses a second page', () =>
    Effect.gen(function* () {
      const document = yield* read({
        threads: [reviewThread('thread-1', page([reviewComment('comment-1', bot('copilot'))]))],
        pullRequest: { reviewThreads: connection([threadNode(false)], true) },
      });

      expect(document.threads.map((feedbackThread) => feedbackThread.id)).toEqual(['thread-1']);
      expect(document.ready).toBe(false);

      expect(document.blockers).toEqual([
        "verdict not read: gh returned more than 100 entries in 'reviewThreads', and fyr reads only the first 100",
      ]);
    }),
  );

  it.effect('gives the verdict of the head that the pull request reports', () =>
    Effect.gen(function* () {
      const document = yield* read({ details: { headRefOid: earlierHead } });

      expect(document.pullRequest.headRefOid).toBe(earlierHead);
      expect(document.ready).toBe(true);
      expect(document.blockers).toEqual([]);
    }),
  );

  it.effect('gives no verdict for a head that moved during the read', () =>
    Effect.gen(function* () {
      const document = yield* read({ pullRequest: { headRefOid: earlierHead } });

      expect(document.pullRequest.headRefOid).toBe(head);
      expect(document.ready).toBe(false);
      expect(document.blockers).toEqual([`head moved during the read: ${earlierHead}`]);
    }),
  );

  it.effect('names an unresolved thread of the verdict read as a blocker', () =>
    Effect.gen(function* () {
      const document = yield* read({
        pullRequest: { reviewThreads: connection([threadNode(false), threadNode(true)]) },
      });

      expect(document.blockers).toEqual(['1 unresolved thread']);
    }),
  );

  it.effect('gives no ready verdict for a pull request that merged', () =>
    Effect.gen(function* () {
      const document = yield* read({
        details: { state: 'MERGED' },
        pullRequest: { state: 'MERGED', baseRef: null },
      });

      expect(document.ready).toBe(false);
      expect(document.blockers).toEqual(['pull request is merged']);
    }),
  );

  it.effect('gives no verdict for a pull request that reopened during the read', () =>
    Effect.gen(function* () {
      const document = yield* read({ details: { state: 'CLOSED' } });

      expect(document).toMatchObject({
        ready: false,
        blockers: ['state changed during the read: open'],
        pullRequest: { rebase: null, checks: null },
      });
    }),
  );

  it.effect('gives no rebase for a conflicting pull request that closed during the read', () =>
    Effect.gen(function* () {
      const document = yield* read({
        details: { mergeable: 'CONFLICTING' },
        pullRequest: { state: 'CLOSED' },
      });

      expect(document).toMatchObject({
        blockers: ['state changed during the read: closed'],
        pullRequest: { rebase: null, checks: null },
      });
    }),
  );

  it.effect('keeps only the submitted reviews that have a summary', () =>
    Effect.gen(function* () {
      const document = yield* read({
        reviews: [
          reviewSummary('review-1', account('octocat'), 'Two points.'),
          reviewSummary('review-2', account('octocat'), ''),
          reviewSummary('review-3', account('octocat'), ' \n '),
          { ...reviewSummary('review-4', account('sQVe'), 'A draft.'), state: 'PENDING' },
        ],
      });

      expect(document.reviews.map((review) => review.id)).toEqual(['review-1']);
    }),
  );

  it.effect('keeps a resolved thread and says that it is resolved', () =>
    Effect.gen(function* () {
      const comments = page([reviewComment('comment-1', account('octocat'))]);

      const document = yield* read({
        threads: [
          reviewThread('thread-1', comments),
          reviewThread('thread-2', comments, { isResolved: true }),
        ],
      });

      expect(document.threads.map((thread) => [thread.id, thread.isResolved])).toEqual([
        ['thread-1', false],
        ['thread-2', true],
      ]);
    }),
  );

  it.effect('reads a deleted author as null with the kind other, also for the last comment', () =>
    Effect.gen(function* () {
      const document = yield* read({
        threads: [
          reviewThread(
            'thread-1',
            page([reviewComment('comment-1', account('sQVe')), reviewComment('comment-2', null)]),
            { isOutdated: true, line: null },
          ),
        ],
        reviews: [reviewSummary('review-1', null, 'Two points.')],
        comments: [conversationComment('comment-3', null)],
      });

      const [thread] = document.threads;

      expect({
        line: thread?.line,
        isOutdated: thread?.isOutdated,
        lastCommentAuthor: thread?.lastCommentAuthor,
        threadAuthors: thread?.comments.map((comment) => [comment.author, comment.authorKind]),
        reviewAuthors: document.reviews.map((review) => [review.author, review.authorKind]),
        commentAuthors: document.comments.map((comment) => comment.author),
      }).toEqual({
        line: null,
        isOutdated: true,
        lastCommentAuthor: null,
        threadAuthors: [
          ['sQVe', 'other'],
          [null, 'other'],
        ],
        reviewAuthors: [[null, 'other']],
        commentAuthors: [null],
      });
    }),
  );

  it.effect('reads what a pull request has lost as null', () =>
    Effect.gen(function* () {
      const document = yield* read({
        details: { author: null, baseRef: null, headRepository: null },
      });

      expect(document.pullRequest).toMatchObject({
        author: null,
        baseHead: null,
        headRepositoryUrl: null,
      });
    }),
  );

  it.effect('asks for the permission of a login once for its comments and reviews', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      yield* read(
        {
          threads: [
            reviewThread('thread-1', page([reviewComment('comment-1', account('octocat'))])),
            reviewThread('thread-2', page([reviewComment('comment-2', account('octocat'))])),
          ],
          reviews: [reviewSummary('review-1', account('octocat'), 'Two points.')],
        },
        calls,
      );

      expect(calls.filter(isPermissionCall)).toEqual([
        ['api', 'repos/sQVe/fyr/collaborators/octocat/permission'],
      ]);
    }),
  );

  it.effect('compares a failing check with the base branch of the pull request', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      yield* read(
        { details: { baseRefName: 'release/1.x' }, checks: [actionsCheckRun('Check', 'FAILURE')] },
        calls,
      );

      const branches = calls.filter(isRunsCall).map((ghArguments) => ghArguments[5]);

      expect(branches).toEqual(['branch=release/1.x']);
    }),
  );

  it.effect('names the author of the last of three comments as the last author of a thread', () =>
    Effect.gen(function* () {
      const comments = page([
        reviewComment('comment-1', account('octocat')),
        reviewComment('comment-2', account('sQVe')),
        reviewComment('comment-3', bot('copilot')),
      ]);

      const document = yield* read({ threads: [reviewThread('thread-1', comments)] });

      expect(document.threads.map((thread) => thread.lastCommentAuthor)).toEqual(['copilot']);
    }),
  );
});

describe('readFeedback, for the rebase', () => {
  it.effect.each<[string, string | null, FeedbackGitHub]>([
    ['GitHub cannot merge the branch', 'conflict', { pullRequest: { mergeable: 'CONFLICTING' } }],
    ['the merge state is DIRTY', 'conflict', { pullRequest: { mergeStateStatus: 'DIRTY' } }],
    [
      'a rule asks to update a branch that is behind',
      'behind',
      { pullRequest: { mergeStateStatus: 'BEHIND', baseRef: baseWithRules(upToDateRule) } },
    ],
    [
      'no rule asks to update a branch that is behind',
      'none',
      { pullRequest: { mergeStateStatus: 'BEHIND' } },
    ],
    ['the branch is clean', 'none', {}],
    [
      'the pull request merged',
      null,
      {
        details: { state: 'MERGED' },
        pullRequest: { state: 'MERGED', baseRef: null, mergeStateStatus: 'DIRTY' },
      },
    ],
    ['the verdict read is refused', null, { pullRequest: refusedVerdict }],
    [
      'the pull request closed, the verdict read is refused and GitHub cannot merge the branch',
      null,
      { details: { state: 'CLOSED', mergeable: 'CONFLICTING' }, pullRequest: refusedVerdict },
    ],
    [
      'the verdict read is refused and GitHub cannot merge the branch',
      'conflict',
      { details: { mergeable: 'CONFLICTING' }, pullRequest: refusedVerdict },
    ],
    [
      'the head moved during the read',
      null,
      { pullRequest: { headRefOid: earlierHead, mergeStateStatus: 'DIRTY' } },
    ],
    [
      'the head moved during the read and GitHub cannot merge the branch',
      'conflict',
      { details: { mergeable: 'CONFLICTING' }, pullRequest: { headRefOid: earlierHead } },
    ],
  ])('names the rebase when %s as %s', ([_name, rebase, gitHub]) =>
    Effect.gen(function* () {
      const document = yield* read(gitHub);

      expect(document.pullRequest.rebase).toBe(rebase);
    }),
  );
});

const reporting = (...checks: Record<string, unknown>[]) => ({
  statusCheckRollup: { contexts: connection(checks) },
});

const requiredRun = (name: string, conclusion: string | null) => {
  const status = conclusion === null ? 'IN_PROGRESS' : 'COMPLETED';

  return checkRun(name, status, conclusion, { isRequired: true });
};

// Reports both checks that the rules of the fixture require.
const bothRequired = (first: string | null, second: string | null) =>
  reporting(requiredRun('Check', first), requiredRun('review / OCR review', second));

describe('readFeedback, for the checks', () => {
  it.effect.each<[string, string | null, FeedbackGitHub]>([
    [
      'no check counts',
      'none',
      { pullRequest: { statusCheckRollup: null, baseRef: baseWithRules() } },
    ],
    [
      'a counted check failed while another runs',
      'failed',
      { pullRequest: bothRequired('FAILURE', null) },
    ],
    [
      'a counted check was cancelled',
      'failed',
      { pullRequest: bothRequired('CANCELLED', 'SUCCESS') },
    ],
    ['a counted check runs', 'pending', { pullRequest: bothRequired('SUCCESS', null) }],
    [
      'a required check has not reported',
      'pending',
      { pullRequest: reporting(requiredRun('Check', 'SUCCESS')) },
    ],
    [
      'one counted check passed and another was skipped',
      'passed',
      { pullRequest: bothRequired('SUCCESS', 'SKIPPED') },
    ],
    [
      'one counted check passed and another ended neutral',
      'passed',
      { pullRequest: bothRequired('NEUTRAL', 'SUCCESS') },
    ],
    [
      'every counted check was skipped or ended neutral',
      'skipped',
      { pullRequest: bothRequired('SKIPPED', 'NEUTRAL') },
    ],
    [
      'a skipped check stands beside a running one',
      'pending',
      { pullRequest: bothRequired('SKIPPED', null) },
    ],
    ['only a check that does not count failed', 'passed', {}],
    [
      'only an optional check passed',
      'passed',
      {
        pullRequest: {
          statusCheckRollup: {
            contexts: connection([checkRun('Mutation', 'COMPLETED', 'SUCCESS')]),
          },
          baseRef: baseWithRules(),
        },
      },
    ],
    ['the verdict read is refused', null, { pullRequest: refusedVerdict }],
    [
      'the head moved during the read',
      null,
      { pullRequest: { headRefOid: earlierHead, ...bothRequired('FAILURE', 'SUCCESS') } },
    ],
  ])('names the checks when %s as %s', ([_name, checks, gitHub]) =>
    Effect.gen(function* () {
      const document = yield* read(gitHub);

      expect(document.pullRequest.checks).toBe(checks);
    }),
  );
});
