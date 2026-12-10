import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { refuseGit } from '../../../../tests/cliHarness.ts';
import { makeFeedbackGh } from '../../../../tests/feedbackGh.ts';
import type { FeedbackGitHub } from '../../../../tests/feedbackGh.ts';
import { makeGitHubFake } from '../../../../tests/feedbackGitHub.ts';
import {
  effectsWith,
  makeHistory,
  publishWithLock,
  readDocumentText,
  writePlan,
} from '../../../../tests/feedbackPublish.ts';
import {
  account,
  actionsCheckRun,
  conversationComment,
  page,
  reviewComment,
  reviewSummary,
  reviewThread,
  runJob,
} from '../../../../tests/feedbackResponse.ts';
import { withGh } from '../../../../tests/ghService.ts';
import { withGit } from '../../../../tests/gitService.ts';
import { earlierHead, head } from '../../../../tests/pullRequestResponse.ts';
import { inputError } from '../../publish/json.ts';
import { parseBaseline } from './baseline.ts';
import type { PublishPlan } from './plan.ts';
import { checkPlan } from './preflight.ts';
import { planWrites } from './writes.ts';

type JsonRecord = Record<string, unknown>;

const emptyPlan: PublishPlan = {
  document: { path: '/tmp/feedback.json', sha256: 'a'.repeat(64) },
  push: undefined,
  body: undefined,
  reruns: [],
  replies: [],
  summaryComment: undefined,
  resolves: [],
};

// Checks a plan that was judged from `before` against a pull request that holds `after` now.
const check = (
  planChanges: Partial<PublishPlan>,
  before: FeedbackGitHub,
  after: FeedbackGitHub = before,
  runGit = refuseGit,
) => {
  const baseline = parseBaseline(JSON.parse(readDocumentText(before)));
  const writes = planWrites({ ...emptyPlan, ...planChanges }, baseline);

  return checkPlan(writes).pipe(
    Effect.map((preflight) =>
      preflight.outcome === 'clear'
        ? { outcome: preflight.outcome, writes: preflight.writes }
        : preflight,
    ),
    withGh(makeFeedbackGh(after)),
    withGit(runGit),
  );
};

const point = reviewComment('comment-1', account('octocat'));
const reply = 'Fixed in `1111111`.';

const ownReply: JsonRecord = { ...reviewComment('comment-9', account('sQVe')), body: reply };

const threadWith = (comments: JsonRecord[], changes: JsonRecord = {}): FeedbackGitHub => ({
  threads: [reviewThread('thread-1', page(comments), changes)],
});

const open = threadWith([point]);
const baselineThread = parseBaseline(JSON.parse(readDocumentText(open))).threads[0];

const replies = [{ threadId: 'thread-1', body: reply }];
const resolves = ['thread-1'];

const drift = (text: string) => ({ outcome: 'stopped', problems: [{ kind: 'drift', text }] });

describe('checkPlan', () => {
  it.effect('lists every write of a plan in the order publish sends them', () =>
    Effect.gen(function* () {
      const { runGit, head: pullRequestHead, fix } = makeHistory();

      const gitHub: FeedbackGitHub = {
        ...open,
        details: { headRefOid: pullRequestHead },
        comments: [conversationComment('comment-4', account('octocat'))],
      };

      const plan = {
        push: fix,
        body: 'Adds the read and the publish.',
        replies,
        summaryComment: 'Both points are fixed.',
        resolves,
      };

      expect(yield* check(plan, gitHub, gitHub, runGit)).toEqual({
        outcome: 'clear',
        writes: [
          {
            kind: 'push',
            state: 'planned',
            isForcePush: false,
            push: {
              sha: fix,
              url: 'https://github.com/sQVe/fyr',
              branch: 'feat/read',
              lease: pullRequestHead,
              gitArguments: [
                'push',
                '--no-follow-tags',
                '--no-recurse-submodules',
                `--force-with-lease=refs/heads/feat/read:${pullRequestHead}`,
                'https://github.com/sQVe/fyr',
                `${fix}:refs/heads/feat/read`,
              ],
            },
          },
          {
            kind: 'body',
            state: 'planned',
            from: 'Adds the read.',
            to: 'Adds the read and the publish.',
          },
          { kind: 'reply', state: 'planned', thread: baselineThread, body: reply },
          {
            kind: 'summaryComment',
            state: 'planned',
            body: 'Both points are fixed.',
            sources: {
              comments: [{ id: 'comment-4', body: 'Body of comment-4', lastEditedAt: null }],
              reviews: [],
            },
          },
          { kind: 'resolve', state: 'planned', thread: baselineThread },
        ],
      });
    }),
  );

  it.effect('says that each write is in place already after a run that sent them all', () =>
    Effect.gen(function* () {
      const { runGit, head: pullRequestHead, fix } = makeHistory();

      const before: FeedbackGitHub = { ...open, details: { headRefOid: pullRequestHead } };

      const after: FeedbackGitHub = {
        ...threadWith([point, ownReply], { isResolved: true }),
        details: { headRefOid: fix, body: 'Adds the read and the publish.' },
        comments: [
          { ...conversationComment('comment-8', account('sQVe')), body: 'Both points are fixed.' },
        ],
      };

      const plan = {
        push: fix,
        body: 'Adds the read and the publish.',
        replies,
        summaryComment: 'Both points are fixed.',
        resolves,
      };

      const result = yield* check(plan, before, after, runGit);

      const states =
        result.outcome === 'clear' ? result.writes.map((write) => write.state) : result;

      expect(states).toEqual(['already', 'already', 'already', 'already', 'already']);
    }),
  );

  it.effect('plans a force-push for a commit that the head is no ancestor of', () =>
    Effect.gen(function* () {
      const { runGit, head: pullRequestHead, rebasedHead } = makeHistory();
      const gitHub = { details: { headRefOid: pullRequestHead } };

      expect(yield* check({ push: rebasedHead }, gitHub, gitHub, runGit)).toMatchObject({
        outcome: 'clear',
        writes: [{ kind: 'push', state: 'planned', isForcePush: true }],
      });
    }),
  );

  it.effect.each([
    ['merged', { state: 'MERGED' }, 'the pull request is merged'],
    ['closed', { state: 'CLOSED' }, 'the pull request is closed'],
  ] as const)(
    'stops for a pull request that is %s, and names nothing else',
    ([_name, details, text]) =>
      Effect.gen(function* () {
        const after = { ...threadWith([]), details: { ...details, body: 'Another body.' } };

        expect(yield* check({ body: 'New body.', replies }, open, after)).toEqual(drift(text));
      }),
  );

  // git prints the key of a rule with its last part in lowercase.
  it.effect.each([
    [
      'pushInsteadOf',
      'url.https://github.com/octocat/fyr',
      'pushInsteadOf',
      'https://github.com/sQVe/',
    ],
    ['insteadOf', 'url.git@example.com:fyr', 'insteadOf', 'https://github.com/sQVe/fyr'],
    ['insteadOf with an empty value', 'url.https://example.com/', 'insteadOf', ''],
  ] as const)('refuses a push whose URL a %s rule rewrites', ([_name, base, variable, prefix]) =>
    Effect.gen(function* () {
      const { runGit, head: pullRequestHead, fix } = makeHistory();
      const gitHub = { details: { headRefOid: pullRequestHead } };
      const rule = `${base}.${variable.toLowerCase()}`;

      runGit(['config', `${base}.${variable}`, prefix]);

      expect(yield* check({ push: fix }, gitHub, gitHub, runGit)).toEqual({
        outcome: 'stopped',
        problems: [
          {
            kind: 'refused',
            text: `git rewrites the URL https://github.com/sQVe/fyr by ${rule}, so the push could reach another repository`,
          },
        ],
      });
    }),
  );

  it.effect('pushes when a URL rule rewrites only other URLs', () =>
    Effect.gen(function* () {
      const { runGit, head: pullRequestHead, fix } = makeHistory();
      const gitHub = { details: { headRefOid: pullRequestHead } };

      runGit(['config', 'url.git@example.com:.pushInsteadOf', 'https://github.com/sQVe/fyr-other']);

      expect(yield* check({ push: fix }, gitHub, gitHub, runGit)).toMatchObject({
        outcome: 'clear',
      });
    }),
  );

  it.effect('pushes when only a setting that is no URL rule holds the URL', () =>
    Effect.gen(function* () {
      const { runGit, head: pullRequestHead, fix } = makeHistory();
      const gitHub = { details: { headRefOid: pullRequestHead } };

      runGit(['config', 'remote.origin.url', 'https://github.com/sQVe/fyr']);

      expect(yield* check({ push: fix }, gitHub, gitHub, runGit)).toMatchObject({
        outcome: 'clear',
      });
    }),
  );

  it.effect('refuses a push when a URL rule has no value', () =>
    Effect.gen(function* () {
      const { runGit, head: pullRequestHead, fix } = makeHistory();
      const gitHub = { details: { headRefOid: pullRequestHead } };
      const gitFolder = runGit(['rev-parse', '--absolute-git-dir']).trim();

      appendFileSync(join(gitFolder, 'config'), '[url "https://example.com/"]\n\tinsteadOf\n');

      expect(yield* check({ push: fix }, gitHub, gitHub, runGit)).toEqual({
        outcome: 'stopped',
        problems: [
          {
            kind: 'refused',
            text: 'git rewrites the URL https://github.com/sQVe/fyr by url.https://example.com/.insteadof, so the push could reach another repository',
          },
        ],
      });
    }),
  );

  it.effect('stops when the head moved and the plan pushes nothing', () =>
    Effect.gen(function* () {
      const after = { ...open, details: { headRefOid: earlierHead } };

      expect(yield* check({ replies }, open, after)).toEqual(
        drift(`the head is ${earlierHead}, and the document has ${head}`),
      );
    }),
  );

  it.effect('stops when the head is neither the one of the document nor the pushed one', () =>
    Effect.gen(function* () {
      const { runGit, head: pullRequestHead, fix, rebasedHead } = makeHistory();
      const before = { details: { headRefOid: pullRequestHead } };
      const after = { details: { headRefOid: rebasedHead } };

      expect(yield* check({ push: fix }, before, after, runGit)).toEqual(
        drift(`the head is ${rebasedHead}, and the document has ${pullRequestHead}`),
      );
    }),
  );

  it.effect('stops a push when the head branch and repository changed at the same commit', () =>
    Effect.gen(function* () {
      const { runGit, head: pullRequestHead, fix } = makeHistory();
      const before = { details: { headRefOid: pullRequestHead } };

      const after = {
        details: {
          headRefOid: pullRequestHead,
          headRefName: 'feat/renamed',
          headRepository: { url: 'https://github.com/octocat/fyr' },
        },
      };

      expect(yield* check({ push: fix }, before, after, runGit)).toEqual({
        outcome: 'stopped',
        problems: [
          {
            kind: 'drift',
            text: 'the head branch is feat/renamed, and the document has feat/read',
          },
          {
            kind: 'drift',
            text: 'the head repository is https://github.com/octocat/fyr, and the document has https://github.com/sQVe/fyr',
          },
        ],
      });
    }),
  );

  it.effect('stops before any write when the pull request moved to another base branch', () =>
    Effect.gen(function* () {
      const { planPath, digest } = writePlan({ replies }, open);
      const retargeted = { ...open, details: { baseRefName: 'release/1.x' } };
      const gitHub = makeGitHubFake(retargeted, makeHistory().runGit);
      const fakes = effectsWith(gitHub.runGh, gitHub.runGit);

      const result = yield* publishWithLock(planPath, digest, fakes);

      expect(result).toMatchObject(
        drift('the base branch is release/1.x, and the document has main'),
      );

      expect(gitHub.writeCalls).toBe(0);
    }),
  );

  it.effect('stops when the body is neither the one of the document nor the planned one', () =>
    Effect.gen(function* () {
      const after = { details: { body: 'Adds the read. Closes #1.' } };

      expect(yield* check({ body: 'Adds the read and the publish.' }, {}, after)).toEqual(
        drift('the body of the pull request changed since the document was read'),
      );
    }),
  );

  it.effect('names each target that changed', () =>
    Effect.gen(function* () {
      const after = { details: { headRefOid: earlierHead, body: 'Adds the read. Closes #1.' } };

      expect(yield* check({ body: 'Adds the read and the publish.' }, {}, after)).toEqual({
        outcome: 'stopped',
        problems: [
          { kind: 'drift', text: `the head is ${earlierHead}, and the document has ${head}` },
          {
            kind: 'drift',
            text: 'the body of the pull request changed since the document was read',
          },
        ],
      });
    }),
  );

  it.effect('leaves a changed body alone when the plan does not edit it', () =>
    Effect.gen(function* () {
      const after = { ...open, details: { body: 'Adds the read. Closes #1.' } };

      expect((yield* check({ replies }, open, after)).outcome).toBe('clear');
    }),
  );
});

describe('checkPlan, for a thread', () => {
  const other = reviewComment('comment-2', account('octocat'));
  const gone = 'the thread thread-1 is gone';
  const changed = 'the comments of the thread thread-1 changed since the document was read';
  const nowResolved = 'the thread thread-1 is resolved now, and the document has it open';
  const nowOpen = 'the thread thread-1 is open now, and the document has it resolved';

  it.effect.each<[string, Partial<PublishPlan>, FeedbackGitHub, FeedbackGitHub, string]>([
    ['the thread is gone', { replies }, open, { threads: [] }, gone],
    ['a resolved thread is gone', { resolves }, open, { threads: [] }, gone],
    [
      'a comment was edited',
      { replies },
      open,
      threadWith([{ ...point, lastEditedAt: '2026-12-06T08:00:00Z' }]),
      changed,
    ],
    [
      'another comment with the same text took the place of a comment',
      { replies },
      open,
      threadWith([{ ...point, id: 'comment-7' }]),
      changed,
    ],
    [
      'a comment has another body',
      { replies },
      open,
      threadWith([{ ...point, body: 'x' }]),
      changed,
    ],
    [
      'a comment was deleted',
      { replies },
      threadWith([point, other]),
      threadWith([point]),
      changed,
    ],
    ['another comment took its place', { replies }, open, threadWith([other]), changed],
    ['someone else wrote a comment', { replies }, open, threadWith([point, other]), changed],
    [
      'someone else wrote the planned text',
      { replies },
      open,
      threadWith([point, { ...ownReply, author: account('octocat') }]),
      changed,
    ],
    [
      'a deleted account wrote the planned text',
      { replies },
      open,
      threadWith([point, { ...ownReply, author: null }]),
      changed,
    ],
    [
      'the signed-in account wrote another text',
      { replies },
      open,
      threadWith([point, { ...ownReply, body: 'Fixed.' }]),
      changed,
    ],
    [
      'a comment follows the planned reply',
      { replies },
      open,
      threadWith([point, ownReply, other]),
      changed,
    ],
    [
      'a thread to resolve got a comment',
      { resolves },
      open,
      threadWith([point, ownReply]),
      changed,
    ],
    [
      'someone resolved a thread that the plan answers',
      { replies },
      open,
      threadWith([point], { isResolved: true }),
      nowResolved,
    ],
    [
      'someone resolved a thread before the planned reply',
      { replies, resolves },
      open,
      threadWith([point], { isResolved: true }),
      nowResolved,
    ],
    [
      'a thread with the planned reply was resolved, and the plan resolves none',
      { replies },
      open,
      threadWith([point, ownReply], { isResolved: true }),
      nowResolved,
    ],
    [
      'someone opened a resolved thread again',
      { replies },
      threadWith([point], { isResolved: true }),
      open,
      nowOpen,
    ],
    [
      'someone opened a thread again that the plan resolves',
      { resolves },
      threadWith([point], { isResolved: true }),
      open,
      nowOpen,
    ],
  ])('stops when %s', ([_name, plan, before, after, text]) =>
    Effect.gen(function* () {
      expect(yield* check(plan, before, after)).toEqual(drift(text));
    }),
  );

  it.effect('names a thread once when the plan answers and resolves it', () =>
    Effect.gen(function* () {
      expect(yield* check({ replies, resolves }, open, { threads: [] })).toEqual(drift(gone));
    }),
  );

  it.effect.each<[string, Partial<PublishPlan>, FeedbackGitHub, FeedbackGitHub, string[]]>([
    ['nothing landed', { replies, resolves }, open, open, ['planned', 'planned']],
    [
      'the reply landed',
      { replies, resolves },
      open,
      threadWith([point, ownReply]),
      ['already', 'planned'],
    ],
    [
      'the reply and the resolve landed',
      { replies, resolves },
      open,
      threadWith([point, ownReply], { isResolved: true }),
      ['already', 'already'],
    ],
    [
      'a resolve without a reply landed',
      { resolves },
      open,
      threadWith([point], { isResolved: true }),
      ['already'],
    ],
    [
      'the document has the thread resolved',
      { replies, resolves },
      threadWith([point], { isResolved: true }),
      threadWith([point], { isResolved: true }),
      ['planned', 'already'],
    ],
  ])('gives each write of a thread its state when %s', ([_name, plan, before, after, states]) =>
    Effect.gen(function* () {
      const result = yield* check(plan, before, after);
      const found = result.outcome === 'clear' ? result.writes.map((write) => write.state) : result;

      expect(found).toEqual(states);
    }),
  );

  it.effect('checks each thread against its own comments', () =>
    Effect.gen(function* () {
      const second = reviewThread('thread-2', page([other]));
      const before = { threads: [reviewThread('thread-1', page([point])), second] };
      const after = { threads: [reviewThread('thread-1', page([point, ownReply])), second] };

      const plan = { replies: [...replies, { threadId: 'thread-2', body: 'Not worth changing.' }] };
      const result = yield* check(plan, before, after);

      expect(result).toMatchObject({
        outcome: 'clear',
        writes: [
          { kind: 'reply', state: 'already', thread: { id: 'thread-1' } },
          { kind: 'reply', state: 'planned', thread: { id: 'thread-2' } },
        ],
      });
    }),
  );
});

describe('checkPlan, for two threads', () => {
  const other = reviewComment('comment-2', account('octocat'));
  const second = reviewThread('thread-2', page([other]));
  const before = { threads: [reviewThread('thread-1', page([point])), second] };

  it.effect('knows the reply in each thread as the one that the plan holds for that thread', () =>
    Effect.gen(function* () {
      const otherReply = 'Not worth changing.';
      const landed = { ...reviewComment('comment-8', account('sQVe')), body: otherReply };

      const after = {
        threads: [
          reviewThread('thread-1', page([point])),
          reviewThread('thread-2', page([other, landed])),
        ],
      };

      const plan = { replies: [...replies, { threadId: 'thread-2', body: otherReply }] };

      expect(yield* check(plan, before, after)).toMatchObject({
        outcome: 'clear',
        writes: [
          { kind: 'reply', state: 'planned', thread: { id: 'thread-1' } },
          { kind: 'reply', state: 'already', thread: { id: 'thread-2' } },
        ],
      });
    }),
  );

  it.effect('stops for a resolved thread that the plan answers and does not resolve', () =>
    Effect.gen(function* () {
      const after = {
        threads: [reviewThread('thread-1', page([point, ownReply]), { isResolved: true }), second],
      };

      expect(yield* check({ replies, resolves: ['thread-2'] }, before, after)).toEqual(
        drift('the thread thread-1 is resolved now, and the document has it open'),
      );
    }),
  );
});

describe('checkPlan, for the summary comment', () => {
  const summaryComment = 'Both points are fixed.';
  const known = { ...conversationComment('comment-4', account('sQVe')), body: summaryComment };
  const knownSource = { id: 'comment-4', body: summaryComment, lastEditedAt: null };
  const before = { comments: [known] };

  it.effect('stops when another account posted the planned summary comment', () =>
    Effect.gen(function* () {
      const comments = [known, { ...known, id: 'comment-8', author: account('octocat') }];

      expect(yield* check({ summaryComment }, before, { comments })).toEqual(
        drift('the planned summary matches a new comment by another account (comment-8)'),
      );
    }),
  );

  it.effect.each<[string, JsonRecord[], string]>([
    ['no comment is new', [known], 'planned'],
    [
      'someone else wrote another text',
      [known, { ...known, id: 'comment-8', author: account('octocat'), body: 'Another point.' }],
      'planned',
    ],
    [
      'the signed-in account wrote another text',
      [known, { ...known, id: 'comment-8', body: 'One point is fixed.' }],
      'planned',
    ],
    ['a new comment holds the planned text', [known, { ...known, id: 'comment-8' }], 'already'],
    [
      'a new comment holds the planned text after another new one',
      [known, conversationComment('comment-7', account('octocat')), { ...known, id: 'comment-8' }],
      'already',
    ],
  ])('says %s: %s', ([_name, comments, state]) =>
    Effect.gen(function* () {
      expect(yield* check({ summaryComment }, before, { comments })).toEqual({
        outcome: 'clear',
        writes: [
          {
            kind: 'summaryComment',
            state,
            body: summaryComment,
            sources: { comments: [knownSource], reviews: [] },
          },
        ],
      });
    }),
  );
});

describe('checkPlan, for the sources of the summary comment', () => {
  const summaryComment = 'Both points are fixed.';
  const comment = conversationComment('comment-4', account('octocat'));
  const review = reviewSummary('review-1', account('octocat'), 'Please split the read.');
  const before = { comments: [comment], reviews: [review] };
  const editedAt = '2026-12-07T11:00:00Z';

  it.effect.each<[string, FeedbackGitHub, string]>([
    [
      'a top-level comment was edited',
      { reviews: [review], comments: [{ ...comment, body: 'Edited.', lastEditedAt: editedAt }] },
      'the top-level comment comment-4 changed since the document was read',
    ],
    [
      'a top-level comment is gone',
      { reviews: [review], comments: [] },
      'the top-level comment comment-4 is gone',
    ],
    [
      'a review summary was edited',
      { comments: [comment], reviews: [{ ...review, body: 'Split it.', lastEditedAt: editedAt }] },
      'the review review-1 changed since the document was read',
    ],
    [
      'a review summary is gone',
      { comments: [comment], reviews: [] },
      'the review review-1 is gone',
    ],
  ])('stops when %s', ([_name, after, text]) =>
    Effect.gen(function* () {
      expect(yield* check({ summaryComment }, before, after)).toEqual(drift(text));
    }),
  );

  it.effect('lets a new review summary stay', () =>
    Effect.gen(function* () {
      const newReview = reviewSummary('review-2', account('octocat'), 'One more point.');
      const after = { ...before, reviews: [review, newReview] };

      expect(yield* check({ summaryComment }, before, after)).toMatchObject({ outcome: 'clear' });
    }),
  );

  it.effect('leaves the sources alone when the plan posts no summary comment', () =>
    Effect.gen(function* () {
      const after = { comments: [], reviews: [] };

      expect(yield* check({ body: 'New body.' }, before, after)).toMatchObject({
        outcome: 'clear',
      });
    }),
  );
});

describe('checkPlan, for a first rerun', () => {
  it.effect('plans a rerun while the run is at the attempt of the document', () =>
    Effect.gen(function* () {
      const runId = 47_669_376_169;
      const jobId = 146_144_666_842;
      const reruns = [{ runId, jobId }];

      const failing: FeedbackGitHub = {
        checks: [actionsCheckRun('Check', 'FAILURE')],
        jobs: { [jobId]: { id: jobId, run_attempt: 1 } },
        runAttempts: { [runId]: 1 },
      };

      const rerun = { name: 'Check', runId, jobId, attempt: 1, headSha: head };

      expect(yield* check({ reruns }, failing)).toEqual({
        outcome: 'clear',
        writes: [{ kind: 'rerun', state: 'planned', check: rerun }],
      });
    }),
  );
});

describe('checkPlan, for a rerun', () => {
  const runId = 47_669_376_169;
  const jobId = 146_144_666_842;
  const laterJobId = 146_144_666_900;
  const failing: FeedbackGitHub = { checks: [actionsCheckRun('Check', 'FAILURE')] };
  const reruns = [{ runId, jobId }];

  const rerun = { name: 'Check', runId, jobId, attempt: 2, headSha: head };

  // The run after a rerun: its third attempt holds `jobs`, and the job `laterJobId` ran in `attempt`.
  const rerunWith = (jobs: JsonRecord[], attempt: number): FeedbackGitHub => ({
    ...failing,
    runAttempts: { [runId]: 3 },
    runJobs: { [runId]: jobs },
    jobs: { [laterJobId]: { id: laterJobId, run_attempt: attempt } },
  });

  it.effect('says that a rerun is in place when the job ran in the next attempt', () =>
    Effect.gen(function* () {
      const after = rerunWith([runJob(1, 'Lint', 'success'), runJob(laterJobId, 'Check', null)], 3);

      expect(yield* check({ reruns }, failing, after)).toEqual({
        outcome: 'clear',
        writes: [{ kind: 'rerun', state: 'already', check: rerun }],
      });
    }),
  );

  it.effect('reports drift when the next attempt has two jobs of the planned job name', () =>
    Effect.gen(function* () {
      const after = rerunWith(
        [runJob(laterJobId, 'Check', null), runJob(jobId, 'Check', 'failure')],
        3,
      );

      expect(yield* check({ reruns }, failing, after)).toEqual(
        drift(`the run ${runId} has more than one job named Check in attempt 3`),
      );
    }),
  );

  it.effect.each<[string, FeedbackGitHub, number]>([
    ['the run is two attempts on', { ...failing, runAttempts: { [runId]: 4 } }, 4],
    [
      'the run is two attempts on, and the job ran in the last one',
      { ...rerunWith([runJob(laterJobId, 'Check', null)], 4), runAttempts: { [runId]: 4 } },
      4,
    ],
    ['the run is an attempt back', { ...failing, runAttempts: { [runId]: 1 } }, 1],
    ['the next attempt holds no job of that name', rerunWith([runJob(1, 'Lint', null)], 3), 3],
    [
      'the job of that name ran in an earlier attempt',
      rerunWith([runJob(laterJobId, 'Check', 'failure')], 2),
      3,
    ],
  ])('stops when %s', ([_name, after, attempt]) =>
    Effect.gen(function* () {
      expect(yield* check({ reruns }, failing, after)).toEqual(
        drift(`the run ${runId} is at attempt ${attempt}, and the document has attempt 2`),
      );
    }),
  );
});

describe('checkPlan, when it cannot check', () => {
  it.effect('refuses a document about another pull request than the one gh reads', () =>
    Effect.gen(function* () {
      const after = {
        details: { id: 'PR_kwDOWDyK-M6otHer', url: 'https://github.com/sQVe/other/pull/30' },
      };

      expect(yield* Effect.flip(check({ body: 'New body.' }, {}, after))).toEqual(
        inputError(
          'gh reads https://github.com/sQVe/other/pull/30 as #30, and the document is about ' +
            'https://github.com/sQVe/fyr/pull/30; run publish in the repository of the document',
        ),
      );
    }),
  );

  it.effect('refuses an annotated tag object as a push target', () =>
    Effect.gen(function* () {
      const { repository, runGit, head: pullRequestHead } = makeHistory();

      repository.runGit(['tag', '-a', 'annotated', '-m', 'annotated tag']);

      const tag = repository.runGit(['rev-parse', 'annotated']).trim();
      const gitHub = { details: { headRefOid: pullRequestHead } };

      expect(yield* Effect.flip(check({ push: tag }, gitHub, gitHub, runGit))).toEqual(
        inputError(`plan.push names ${tag}, which is a tag object; name the commit itself`),
      );
    }),
  );

  it.effect('names a tag object as such when it points to a tree', () =>
    Effect.gen(function* () {
      const { repository, runGit, head: pullRequestHead } = makeHistory();

      repository.runGit(['tag', '-a', 'annotated-tree', '-m', 'annotated tree', 'HEAD^{tree}']);

      const tag = repository.runGit(['rev-parse', 'annotated-tree']).trim();
      const gitHub = { details: { headRefOid: pullRequestHead } };

      expect(yield* Effect.flip(check({ push: tag }, gitHub, gitHub, runGit))).toEqual(
        inputError(`plan.push names ${tag}, which is a tag object; name the commit itself`),
      );
    }),
  );

  it.effect('refuses to push a commit that the repository lacks', () =>
    Effect.gen(function* () {
      const { runGit, head: pullRequestHead } = makeHistory();
      const gitHub = { details: { headRefOid: pullRequestHead } };
      const missing = '1'.repeat(40);

      expect(yield* Effect.flip(check({ push: missing }, gitHub, gitHub, runGit))).toEqual(
        inputError(`plan.push names ${missing}, which is no commit in this repository`),
      );
    }),
  );

  it.effect('reports a changed base branch also when the repository lacks the head', () =>
    Effect.gen(function* () {
      const { runGit, fix } = makeHistory();
      const after = { details: { baseRefName: 'release/1.x' } };

      expect(yield* check({ push: fix }, {}, after, runGit)).toMatchObject(
        drift('the base branch is release/1.x, and the document has main'),
      );
    }),
  );

  it.effect('checks no rerun once the base branch changed', () =>
    Effect.gen(function* () {
      const reruns = [{ runId: 47_669_376_169, jobId: 146_144_666_842 }];

      const failing: FeedbackGitHub = {
        checks: [actionsCheckRun('Check', 'FAILURE')],
        jobs: { [146_144_666_842]: { id: 146_144_666_842, run_attempt: 1 } },
        runAttempts: { [47_669_376_169]: 1 },
      };

      const after = { ...failing, details: { baseRefName: 'release/1.x' }, runAttempts: {} };

      expect(yield* check({ reruns }, failing, after)).toMatchObject(
        drift('the base branch is release/1.x, and the document has main'),
      );
    }),
  );

  it.effect('refuses to push when the repository lacks the head of the document', () =>
    Effect.gen(function* () {
      const { runGit, fix } = makeHistory();

      expect(yield* Effect.flip(check({ push: fix }, {}, {}, runGit))).toEqual(
        inputError(`this repository lacks ${head}, the head in the document; fetch it first`),
      );
    }),
  );
});
