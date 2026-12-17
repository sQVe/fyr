import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import type { FeedbackGitHub } from '../../../../tests/feedbackGh.ts';
import { makeGitHubFake } from '../../../../tests/feedbackGitHub.ts';
import type { GitHubFake } from '../../../../tests/feedbackGitHub.ts';
import {
  effectsWith,
  findPublishFailure,
  makeHistory,
  publishThreadFixture,
  publishWithLock,
  writePlan,
} from '../../../../tests/feedbackPublish.ts';
import {
  account,
  actionsCheckRun,
  bot,
  page,
  reviewComment,
  reviewSummary,
  reviewThread,
} from '../../../../tests/feedbackResponse.ts';
import { pullRequestId } from '../../../../tests/pullRequestResponse.ts';
import { GitCommandError } from '../../git.ts';
import type { RunGit } from '../../git.ts';
import { GhCommandError } from '../gh/gh.ts';
import type { RunGh } from '../gh/gh.ts';
import type { PublishResult } from './publish.ts';

const lostAnswer = 'Post "https://api.github.com/graphql": read: connection reset by peer';
const rerun = { runId: 47_669_376_169, jobId: 146_144_666_842 };

const rerunnable: FeedbackGitHub = {
  checks: [actionsCheckRun('Check', 'FAILURE')],
  jobs: { [rerun.jobId]: { run_attempt: 1 } },
  runAttempts: { [rerun.runId]: 1 },
};

const threadCommentsOf = (fake: GitHubFake): unknown[] => {
  const [first] = (fake.state.threads ?? []) as { comments: { nodes: unknown[] } }[];

  return first?.comments.nodes ?? [];
};

const addThreadComment = (fake: GitHubFake, comment: unknown): void => {
  threadCommentsOf(fake).push(comment);
};

const resolveFirstThread = (fake: GitHubFake): void => {
  const [first] = (fake.state.threads ?? []) as { isResolved: boolean }[];

  if (first !== undefined) {
    first.isResolved = true;
  }
};

const changeDetails = (fake: GitHubFake, details: Record<string, unknown>): void => {
  fake.state.details = { ...fake.state.details, ...details };
};

const isDetailsRead = (ghArguments: string[]): boolean =>
  ghArguments.some((argument) => argument.includes('viewer { login }'));

const hasPushed = (fake: GitHubFake): boolean =>
  fake.applied.some((write) => write.startsWith('push '));

const removeLastThreadComment = (fake: GitHubFake): void => {
  threadCommentsOf(fake).pop();
};

// A gh whose reads of the review threads fail after the first `reads` of them.
const badGateway = (): never => {
  throw new GhCommandError({ message: 'gh: HTTP 502: Bad Gateway', exitStatus: 1 });
};

const crash = (): never => {
  throw new Error('the gh runner crashed');
};

const failThreadReadAfter = (
  reads: number,
  fake: GitHubFake,
  failRead: () => never = badGateway,
): RunGh => {
  let readsLeft = reads;

  return (ghArguments) => {
    const isThreadRead = ghArguments.some((argument) => argument.includes('reviewThreads('));

    if (isThreadRead) {
      if (readsLeft === 0) {
        failRead();
      }

      readsLeft -= 1;
    }

    return fake.runGh(ghArguments);
  };
};

const recordPauses =
  (pauses: number[]) =>
  (milliseconds: number): void => {
    pauses.push(milliseconds);
  };

// Effects that note each pause, GitHub read and GitHub write in the order they happen. A run of the
// same event is noted once. Local git reads are left out.
const recordTimeline = (fake: GitHubFake, timeline: string[]) => {
  const note = (event: string): void => {
    if (timeline.at(-1) !== event) {
      timeline.push(event);
    }
  };

  const noteCall = <T>(call: () => T): T => {
    const writeCalls = fake.writeCalls;
    const output = call();
    const event = fake.writeCalls > writeCalls ? 'write' : 'read';

    note(event);

    return output;
  };

  const runGh: RunGh = (ghArguments) => noteCall(() => fake.runGh(ghArguments));

  const runGit: RunGit = (gitArguments, environment) => {
    const isRemote = gitArguments[0] === 'push' || gitArguments[0] === 'ls-remote';
    const call = () => fake.runGit(gitArguments, environment);

    if (isRemote) {
      return noteCall(call);
    }

    return call();
  };

  const sleep = (milliseconds: number): void => {
    note(`pause ${milliseconds}`);
  };

  return { ...effectsWith(runGh, runGit), sleep };
};

// Each write of a result as its kind and outcome, with the reason of a stop.
const summarize = (result: PublishResult) => {
  if (result.outcome === 'stopped') {
    return result;
  }

  const reports = result.reports.map(({ write, outcome }) => `${write.kind} ${outcome}`);

  return result.outcome === 'halted'
    ? { outcome: result.outcome, reports, reason: result.reason, stop: result.stop }
    : { outcome: result.outcome, reports };
};

// Effects whose first `reads` reads of the pull request after the push throw `failure`.
const failReadsAfterPush = (fake: GitHubFake, failure: string, reads: number) => {
  let failsLeft = 0;

  const runGit: RunGit = (gitArguments, environment) => {
    if (gitArguments[0] === 'push') {
      failsLeft = reads;
    }

    return fake.runGit(gitArguments, environment);
  };

  const runGh: RunGh = (ghArguments) => {
    if (isDetailsRead(ghArguments) && failsLeft > 0) {
      failsLeft -= 1;

      throw new GhCommandError({ message: failure, exitStatus: 1 });
    }

    return fake.runGh(ghArguments);
  };

  return { runGit, runGh, failsLeft: () => failsLeft };
};

describe('publishFeedback', () => {
  const { gitHub, reply, thread, threadComment } = publishThreadFixture;

  it.effect('lists the verification files that the pull request changes after the push', () =>
    Effect.gen(function* () {
      const { repository, runGit } = makeHistory();
      const head = repository.commit('stomme.toml', 'schema = 1\n', 'add stomme');
      const fix = repository.commit('knip.json', '{}\n', 'change knip');
      const baseRef = { target: { oid: runGit(['rev-parse', 'main']).trim() } };
      const live = { ...gitHub, details: { headRefOid: head, baseRef } };
      const { planPath, digest } = writePlan({ push: fix }, live);
      const fake = makeGitHubFake(live, runGit);

      const result = yield* publishWithLock(planPath, digest, effectsWith(fake.runGh, fake.runGit));

      expect(result).toMatchObject({
        outcome: 'published',
        notes: ['Verification file: knip.json', 'Verification file: stomme.toml'],
      });
    }),
  );

  it.effect(
    'sends every write in order, pauses and reads again before each one after the first',
    () =>
      Effect.gen(function* () {
        const { runGit, head: pullRequestHead, fix } = makeHistory();
        const live = { ...gitHub, details: { headRefOid: pullRequestHead } };

        const plan = {
          push: fix,
          body: 'New body.',
          replies: [reply],
          summaryComment: 'Thanks for the review.',
          resolves: ['thread-1'],
        };

        const { planPath, digest } = writePlan(plan, live);
        const fake = makeGitHubFake(live, runGit);
        const timeline: string[] = [];

        const result = yield* publishWithLock(planPath, digest, recordTimeline(fake, timeline));

        expect(summarize(result)).toEqual({
          outcome: 'published',
          reports: [
            'push landed',
            'body landed',
            'reply landed',
            'summaryComment landed',
            'resolve landed',
          ],
        });

        expect(fake.applied).toEqual([
          `push ${fix}`,
          `body ${pullRequestId} New body.`,
          'reply thread-1 Not worth changing.',
          `summaryComment ${pullRequestId} Thanks for the review.`,
          'resolve thread-1',
        ]);

        const pausedWrite = ['pause 1000', 'read', 'write'];

        expect(timeline).toEqual([
          'read',
          'write',
          ...pausedWrite,
          ...pausedWrite,
          ...pausedWrite,
          ...pausedWrite,
        ]);
      }),
  );

  it.effect('sends a rerun after the body and before the replies', () =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();
      const before = { ...rerunnable, ...gitHub };

      const plan = {
        body: 'New body.',
        reruns: [rerun],
        replies: [reply],
        summaryComment: 'Thanks for the review.',
        resolves: ['thread-1'],
      };

      const { planPath, digest } = writePlan(plan, before);
      const fake = makeGitHubFake(before, runGit);

      yield* publishWithLock(planPath, digest, effectsWith(fake.runGh, fake.runGit));

      expect(fake.applied).toEqual([
        `body ${pullRequestId} New body.`,
        `rerun ${rerun.runId} ${rerun.jobId}`,
        'reply thread-1 Not worth changing.',
        `summaryComment ${pullRequestId} Thanks for the review.`,
        'resolve thread-1',
      ]);
    }),
  );

  it.effect(
    'skips a write whose target holds it already, and pauses only between sent writes',
    () =>
      Effect.gen(function* () {
        const { runGit } = makeHistory();
        const ownReply = { ...reviewComment('comment-2', account('sQVe')), body: reply.body };
        const before = { threads: [thread] };

        const { planPath, digest } = writePlan(
          { replies: [reply], resolves: ['thread-1'] },
          before,
        );

        const answered = { threads: [{ ...thread, comments: page([threadComment, ownReply]) }] };
        const fake = makeGitHubFake(answered, runGit);
        const pauses: number[] = [];
        const effects = { ...effectsWith(fake.runGh, fake.runGit), sleep: recordPauses(pauses) };

        expect(summarize(yield* publishWithLock(planPath, digest, effects))).toEqual({
          outcome: 'published',
          reports: ['reply already', 'resolve landed'],
        });

        expect(fake.applied).toEqual(['resolve thread-1']);
        expect(pauses).toEqual([]);
      }),
  );

  it.effect('stops at a target that changed after an earlier write, and lists what landed', () =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();
      const { planPath, digest } = writePlan({ body: 'New body.', resolves: ['thread-1'] }, gitHub);
      const fake = makeGitHubFake(gitHub, runGit);

      fake.afterWrite = () => {
        addThreadComment(fake, reviewComment('comment-2', account('mallory')));
      };

      const result = yield* publishWithLock(planPath, digest, effectsWith(fake.runGh, fake.runGit));

      expect(summarize(result)).toEqual({
        outcome: 'halted',
        reports: ['body landed', 'resolve not sent'],
        reason: 'the comments of the thread thread-1 changed since the document was read',
        stop: 'drift',
      });

      expect(fake.applied).toEqual([`body ${pullRequestId} New body.`]);
    }),
  );

  it.effect('does not resolve a thread whose planned reply is gone', () =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();
      const { planPath, digest } = writePlan({ replies: [reply], resolves: ['thread-1'] }, gitHub);
      const fake = makeGitHubFake(gitHub, runGit);

      fake.afterWrite = () => {
        removeLastThreadComment(fake);
      };

      const result = yield* publishWithLock(planPath, digest, effectsWith(fake.runGh, fake.runGit));

      expect(summarize(result)).toEqual({
        outcome: 'halted',
        reports: ['reply landed', 'resolve not sent'],
        reason: 'the thread thread-1 lacks the planned reply',
        stop: 'drift',
      });

      expect(fake.applied).toEqual(['reply thread-1 Not worth changing.']);
    }),
  );

  it.effect.each([
    [
      'refused',
      'unknown',
      "gh: Could not resolve to a node with the global id of 'thread-0'",
      'unknown',
    ],
    ['lost', 'unknown', lostAnswer, 'unknown'],
    ['lostAfter', 'landed', lostAnswer, 'failed-call'],
  ] as const)(
    'stops when a reply call fails as %s, and reports the reply as %s',
    ([kind, outcome, reason, stop]) =>
      Effect.gen(function* () {
        const { runGit } = makeHistory();
        const plan = { body: 'New body.', replies: [reply], resolves: ['thread-1'] };
        const { planPath, digest } = writePlan(plan, gitHub);
        const fake = makeGitHubFake(gitHub, runGit);

        fake.failure = { at: 1, kind };

        const result = yield* publishWithLock(
          planPath,
          digest,
          effectsWith(fake.runGh, fake.runGit),
        );

        expect(summarize(result)).toEqual({
          outcome: 'halted',
          reports: ['body landed', `reply ${outcome}`, 'resolve not sent'],
          reason,
          stop,
        });

        expect(fake.writeCalls).toBe(2);
      }),
  );

  it.effect('reports a reply as unknown when GitHub applies it after the read that missed it', () =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();
      const { planPath, digest } = writePlan({ replies: [reply] }, gitHub);
      const fake = makeGitHubFake(gitHub, runGit);

      fake.failure = { at: 0, kind: 'late' };

      expect(
        summarize(yield* publishWithLock(planPath, digest, effectsWith(fake.runGh, fake.runGit))),
      ).toEqual({
        outcome: 'halted',
        reports: ['reply unknown'],
        reason: lostAnswer,
        stop: 'unknown',
      });

      fake.applyLate();

      expect(
        summarize(yield* publishWithLock(planPath, digest, effectsWith(fake.runGh, fake.runGit))),
      ).toEqual({ outcome: 'published', reports: ['reply already'] });

      expect(fake.applied).toEqual(['reply thread-1 Not worth changing.']);
    }),
  );

  it.effect.each([
    ['refused', 'unknown'],
    ['lost', 'unknown'],
    ['lostAfter', 'landed'],
  ] as const)(
    'reports a summary comment whose call fails as %s as %s, and stops',
    ([kind, outcome]) =>
      Effect.gen(function* () {
        const { runGit } = makeHistory();
        const plan = { body: 'New body.', summaryComment: 'Thanks.', resolves: ['thread-1'] };
        const { planPath, digest } = writePlan(plan, gitHub);
        const fake = makeGitHubFake(gitHub, runGit);

        fake.failure = { at: 1, kind };

        const result = yield* publishWithLock(
          planPath,
          digest,
          effectsWith(fake.runGh, fake.runGit),
        );

        expect(summarize(result)).toMatchObject({
          outcome: 'halted',
          reports: ['body landed', `summaryComment ${outcome}`, 'resolve not sent'],
        });
      }),
  );

  it.effect.each([
    ['refused', 'not sent'],
    ['lost', 'unknown'],
  ] as const)('reports a rerun whose call fails as %s as %s, and stops', ([kind, outcome]) =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();
      const { planPath, digest } = writePlan({ reruns: [rerun], body: 'New body.' }, rerunnable);
      const fake = makeGitHubFake(rerunnable, runGit);

      fake.failure = { at: 1, kind };

      const result = yield* publishWithLock(planPath, digest, effectsWith(fake.runGh, fake.runGit));

      expect(summarize(result)).toMatchObject({
        outcome: 'halted',
        reports: ['body landed', `rerun ${outcome}`],
      });
    }),
  );

  it.effect('reports a refused rerun as not sent when its run moved on before the call', () =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();
      const { planPath, digest } = writePlan({ reruns: [rerun], body: 'New body.' }, rerunnable);
      const fake = makeGitHubFake(rerunnable, runGit);

      fake.failure = { at: 1, kind: 'refused' };

      const runGh: RunGh = (ghArguments) => {
        if (ghArguments.includes('POST')) {
          fake.state.runAttempts = { [rerun.runId]: 3 };
        }

        return fake.runGh(ghArguments);
      };

      const result = yield* publishWithLock(planPath, digest, effectsWith(runGh, fake.runGit));

      expect(summarize(result)).toMatchObject({
        outcome: 'halted',
        reports: ['body landed', 'rerun not sent'],
      });
    }),
  );

  it.effect('reports a run as published when its last write lost the answer but landed', () =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();
      const { planPath, digest } = writePlan({ reruns: [rerun], body: 'New body.' }, rerunnable);
      const fake = makeGitHubFake(rerunnable, runGit);

      fake.failure = { at: 1, kind: 'lostAfter' };

      const result = yield* publishWithLock(planPath, digest, effectsWith(fake.runGh, fake.runGit));

      expect(summarize(result)).toEqual({
        outcome: 'published',
        reports: ['body landed', 'rerun landed'],
      });
    }),
  );

  it.effect('passes on a failed read before the first write call, and sends nothing', () =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();
      const { planPath, digest } = writePlan({ resolves: ['thread-1'] }, gitHub);
      const fake = makeGitHubFake(gitHub, runGit);
      const runGh = failThreadReadAfter(1, fake);

      const failure = yield* findPublishFailure(planPath, digest, effectsWith(runGh, fake.runGit));

      expect(failure).toEqual(
        new GhCommandError({ message: 'gh: HTTP 502: Bad Gateway', exitStatus: 1 }),
      );

      expect(fake.writeCalls).toBe(0);
    }),
  );

  it.effect('stops on a failed read after the first write call, and lists what landed', () =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();
      const { planPath, digest } = writePlan({ body: 'New body.', resolves: ['thread-1'] }, gitHub);
      const fake = makeGitHubFake(gitHub, runGit);
      const runGh = failThreadReadAfter(1, fake);

      expect(
        summarize(yield* publishWithLock(planPath, digest, effectsWith(runGh, fake.runGit))),
      ).toEqual({
        outcome: 'halted',
        reports: ['body landed', 'resolve not sent'],
        reason: 'gh: HTTP 502: Bad Gateway',
        stop: 'failed-call',
      });

      expect(fake.applied).toEqual([`body ${pullRequestId} New body.`]);
    }),
  );

  it.effect('stops on a read that dies after the first write call, and lists what landed', () =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();
      const { planPath, digest } = writePlan({ body: 'New body.', resolves: ['thread-1'] }, gitHub);
      const fake = makeGitHubFake(gitHub, runGit);
      const runGh = failThreadReadAfter(1, fake, crash);

      expect(
        summarize(yield* publishWithLock(planPath, digest, effectsWith(runGh, fake.runGit))),
      ).toEqual({
        outcome: 'halted',
        reports: ['body landed', 'resolve not sent'],
        reason: 'the gh runner crashed',
        stop: 'failed-call',
      });
    }),
  );

  it.effect.each([
    ['moved', true],
    ['was deleted', false],
  ] as const)('sends no push when the remote branch %s after the preflight', ([_name, hasHead]) =>
    Effect.gen(function* () {
      const { runGit, head: pullRequestHead, fix, rebasedHead } = makeHistory();
      const live = { ...gitHub, details: { headRefOid: pullRequestHead } };
      const { planPath, digest } = writePlan({ push: fix, resolves: ['thread-1'] }, live);
      const fake = makeGitHubFake(live, runGit);
      const remoteHead = hasHead ? rebasedHead : undefined;
      const remoteOutput = remoteHead === undefined ? '' : `${remoteHead}\trefs/heads/feat/read\n`;

      const readChangedRemote: RunGit = (gitArguments, environment) =>
        gitArguments[0] === 'ls-remote' ? remoteOutput : fake.runGit(gitArguments, environment);

      const result = yield* publishWithLock(
        planPath,
        digest,
        effectsWith(fake.runGh, readChangedRemote),
      );

      expect(summarize(result)).toEqual({
        outcome: 'halted',
        reports: ['push not sent', 'resolve not sent'],
        reason: `the head is ${String(remoteHead)}, and the document has ${pullRequestHead}`,
        stop: 'drift',
      });

      expect(fake.writeCalls).toBe(0);
    }),
  );

  it.effect('sends no push when a URL rule that rewrites it appears after the preflight', () =>
    Effect.gen(function* () {
      const { runGit, head: pullRequestHead, fix } = makeHistory();
      const live = { ...gitHub, details: { headRefOid: pullRequestHead } };
      const { planPath, digest } = writePlan({ push: fix, resolves: ['thread-1'] }, live);
      const fake = makeGitHubFake(live, runGit);
      let ruleReads = 0;

      const addRuleAfterPreflight: RunGit = (gitArguments, environment) => {
        if (gitArguments[0] !== 'config') {
          return fake.runGit(gitArguments, environment);
        }

        ruleReads += 1;

        return ruleReads === 1
          ? ''
          : 'url.https://github.com/octocat/fyr.pushinsteadof\nhttps://github.com/\0';
      };

      const result = yield* publishWithLock(
        planPath,
        digest,
        effectsWith(fake.runGh, addRuleAfterPreflight),
      );

      expect(summarize(result)).toEqual({
        outcome: 'halted',
        reports: ['push not sent', 'resolve not sent'],
        reason:
          'git rewrites the URL https://github.com/sQVe/fyr by url.https://github.com/octocat/fyr.pushinsteadof, so the push could reach another repository',
        stop: 'refused',
      });

      expect(fake.writeCalls).toBe(0);
    }),
  );

  it.effect.each([
    [
      'replies',
      { replies: [reply], resolves: ['thread-1'] },
      ['reply not sent', 'resolve not sent'],
    ],
    ['resolves', { resolves: ['thread-1'] }, ['resolve not sent']],
    ['reruns', { reruns: [rerun] }, ['rerun not sent']],
  ] as const)(
    'sends no write after the pull request closed, when the plan %s',
    ([_name, planChanges, reports]) =>
      Effect.gen(function* () {
        const { runGit } = makeHistory();
        const before = { ...rerunnable, ...gitHub };
        const { planPath, digest } = writePlan({ body: 'New body.', ...planChanges }, before);
        const fake = makeGitHubFake(before, runGit);

        fake.afterWrite = () => {
          changeDetails(fake, { state: 'CLOSED' });
        };

        const result = yield* publishWithLock(
          planPath,
          digest,
          effectsWith(fake.runGh, fake.runGit),
        );

        expect(summarize(result)).toEqual({
          outcome: 'halted',
          reports: ['body landed', ...reports],
          reason: 'the pull request is closed',
          stop: 'drift',
        });

        expect(fake.applied).toEqual([`body ${pullRequestId} New body.`]);
      }),
  );

  it.effect('sends no reply after the head moved, and names the head that the plan expects', () =>
    Effect.gen(function* () {
      const { runGit, head: pullRequestHead, rebasedHead } = makeHistory();
      const live = { ...gitHub, details: { headRefOid: pullRequestHead } };
      const { planPath, digest } = writePlan({ body: 'New body.', replies: [reply] }, live);
      const fake = makeGitHubFake(live, runGit);

      fake.afterWrite = () => {
        changeDetails(fake, { headRefOid: rebasedHead });
      };

      const result = yield* publishWithLock(planPath, digest, effectsWith(fake.runGh, fake.runGit));

      expect(summarize(result)).toEqual({
        outcome: 'halted',
        reports: ['body landed', 'reply not sent'],
        reason: `the head is ${rebasedHead}, and the plan expects ${pullRequestHead}`,
        stop: 'drift',
      });

      expect(fake.applied).toEqual([`body ${pullRequestId} New body.`]);
    }),
  );

  it.effect('waits for the pull request to show a push that GitHub shows late', () =>
    Effect.gen(function* () {
      const { runGit, head: pullRequestHead, fix } = makeHistory();
      const live = { ...gitHub, details: { headRefOid: pullRequestHead } };
      const plan = { push: fix, replies: [reply], resolves: ['thread-1'] };
      const { planPath, digest } = writePlan(plan, live);
      const fake = makeGitHubFake(live, runGit);
      const events: string[] = [];
      let readsAfterPush: number | undefined;

      const noteRemoteMove: RunGit = (gitArguments, environment) => {
        const output = fake.runGit(gitArguments, environment);

        if (gitArguments[0] === 'push') {
          changeDetails(fake, { headRefOid: pullRequestHead });
          readsAfterPush = 0;
        }

        return output;
      };

      // The pull request shows the pushed commit only at the fourth read that follows the push.
      const runGh: RunGh = (ghArguments) => {
        if (isDetailsRead(ghArguments) && readsAfterPush !== undefined) {
          readsAfterPush += 1;
          events.push('read');

          if (readsAfterPush === 4) {
            changeDetails(fake, { headRefOid: fix });
          }
        }

        return fake.runGh(ghArguments);
      };

      const sleep = (milliseconds: number): void => {
        events.push(`pause ${milliseconds}`);
      };

      const effects = { ...effectsWith(runGh, noteRemoteMove), sleep };
      const result = yield* publishWithLock(planPath, digest, effects);

      expect(summarize(result)).toEqual({
        outcome: 'published',
        reports: ['push landed', 'reply landed', 'resolve landed'],
      });

      expect(fake.applied).toEqual([
        `push ${fix}`,
        'reply thread-1 Not worth changing.',
        'resolve thread-1',
      ]);

      const confirmReads = ['pause 1000', 'read', 'pause 2000', 'read', 'pause 4000', 'read'];

      expect(events.slice(0, 8)).toEqual([...confirmReads, 'pause 8000', 'read']);
    }),
  );

  it.effect('reads the pull request again after a failed read that follows a push', () =>
    Effect.gen(function* () {
      const { runGit, head: pullRequestHead, fix } = makeHistory();
      const live = { ...gitHub, details: { headRefOid: pullRequestHead } };
      const plan = { push: fix, replies: [reply], resolves: ['thread-1'] };
      const { planPath, digest } = writePlan(plan, live);
      const fake = makeGitHubFake(live, runGit);
      const failing = failReadsAfterPush(fake, 'gh: HTTP 502: Bad Gateway', 1);
      const effects = effectsWith(failing.runGh, failing.runGit);

      const result = yield* publishWithLock(planPath, digest, effects);

      expect(summarize(result)).toEqual({
        outcome: 'published',
        reports: ['push landed', 'reply landed', 'resolve landed'],
      });

      expect(failing.failsLeft()).toBe(0);
    }),
  );

  it.effect('reports a push as unknown when the pull request does not show its commit', () =>
    Effect.gen(function* () {
      const { runGit, head: pullRequestHead, fix } = makeHistory();
      const live = { ...gitHub, details: { headRefOid: pullRequestHead } };
      const { planPath, digest } = writePlan({ push: fix, resolves: ['thread-1'] }, live);
      const fake = makeGitHubFake(live, runGit);

      // git reports a push that the pull request does not show, as a push to another branch would.
      const pushElsewhere: RunGit = (gitArguments, environment) =>
        gitArguments[0] === 'push' ? '' : fake.runGit(gitArguments, environment);

      const result = yield* publishWithLock(
        planPath,
        digest,
        effectsWith(fake.runGh, pushElsewhere),
      );

      expect(summarize(result)).toEqual({
        outcome: 'halted',
        reports: ['push unknown', 'resolve not sent'],
        reason: `the head of the pull request is ${pullRequestHead} after the push of ${fix}`,
        stop: 'unknown',
      });

      expect(fake.applied).toEqual([]);
    }),
  );

  it.effect('sends no reply to a thread that another account resolved after the preflight', () =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();

      const otherThread = reviewThread(
        'thread-2',
        page([reviewComment('comment-5', bot('copilot'))]),
      );

      const before = { threads: [thread, otherThread] };
      const plan = { body: 'New body.', replies: [reply], resolves: ['thread-2'] };
      const { planPath, digest } = writePlan(plan, before);
      const fake = makeGitHubFake(before, runGit);
      const ownReply = { ...reviewComment('comment-2', account('sQVe')), body: reply.body };

      fake.afterWrite = () => {
        addThreadComment(fake, ownReply);
        resolveFirstThread(fake);
      };

      const result = yield* publishWithLock(planPath, digest, effectsWith(fake.runGh, fake.runGit));

      expect(summarize(result)).toEqual({
        outcome: 'halted',
        reports: ['body landed', 'reply not sent', 'resolve not sent'],
        reason: 'the thread thread-1 is resolved now, and the document has it open',
        stop: 'drift',
      });
    }),
  );

  it.effect('sends no summary comment after a reviewer edited a review summary', () =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();
      const review = reviewSummary('review-1', account('mallory'), 'Please split the read.');
      const before = { ...gitHub, reviews: [review] };
      const plan = { body: 'New body.', summaryComment: 'Split in two.', resolves: ['thread-1'] };
      const { planPath, digest } = writePlan(plan, before);
      const fake = makeGitHubFake(before, runGit);

      fake.afterWrite = () => {
        fake.state.reviews = [
          { ...review, body: 'Split it in three.', lastEditedAt: '2026-12-07T11:00:00Z' },
        ];
      };

      const result = yield* publishWithLock(planPath, digest, effectsWith(fake.runGh, fake.runGit));

      expect(summarize(result)).toEqual({
        outcome: 'halted',
        reports: ['body landed', 'summaryComment not sent', 'resolve not sent'],
        reason: 'the review review-1 changed since the document was read',
        stop: 'drift',
      });

      expect(fake.applied).toEqual([`body ${pullRequestId} New body.`]);
    }),
  );

  it.effect('confirms a push whose answer was lost on the pull request before it reports it', () =>
    Effect.gen(function* () {
      const { runGit, head: pullRequestHead, fix } = makeHistory();
      const live = { ...gitHub, details: { headRefOid: pullRequestHead } };
      const { planPath, digest } = writePlan({ push: fix, resolves: ['thread-1'] }, live);
      const fake = makeGitHubFake(live, runGit);

      let remoteHead = pullRequestHead;

      // The push moves the branch and loses its answer, and the pull request does not show it.
      const loseAnswerOfPush: RunGit = (gitArguments, environment) => {
        if (gitArguments[0] === 'push') {
          remoteHead = fix;

          throw new GitCommandError({ message: lostAnswer, exitStatus: 128, isToolMissing: false });
        }

        if (gitArguments[0] === 'ls-remote') {
          return `${remoteHead}\trefs/heads/feat/read\n`;
        }

        return fake.runGit(gitArguments, environment);
      };

      const result = yield* publishWithLock(
        planPath,
        digest,
        effectsWith(fake.runGh, loseAnswerOfPush),
      );

      expect(summarize(result)).toEqual({
        outcome: 'halted',
        reports: ['push unknown', 'resolve not sent'],
        reason: `the head of the pull request is ${pullRequestHead} after the push of ${fix}`,
        stop: 'unknown',
      });
    }),
  );

  it.effect('pushes with the untranslated messages of git', () =>
    Effect.gen(function* () {
      const { runGit, head: pullRequestHead, fix } = makeHistory();
      const live = { ...gitHub, details: { headRefOid: pullRequestHead } };
      const { planPath, digest } = writePlan({ push: fix, resolves: ['thread-1'] }, live);
      const fake = makeGitHubFake(live, runGit);
      const pushEnvironments: (NodeJS.ProcessEnv | undefined)[] = [];

      const recordPush: RunGit = (gitArguments, environment) => {
        if (gitArguments[0] === 'push') {
          pushEnvironments.push(environment);
        }

        return fake.runGit(gitArguments, environment);
      };

      yield* publishWithLock(planPath, digest, effectsWith(fake.runGh, recordPush));

      expect(pushEnvironments).toEqual([{ LC_ALL: 'C' }]);
    }),
  );

  it.effect('reports a push that git refused for its lease as not sent', () =>
    Effect.gen(function* () {
      const { runGit, head: pullRequestHead, fix, rebasedHead } = makeHistory();
      const live = { ...gitHub, details: { headRefOid: pullRequestHead } };
      const { planPath, digest } = writePlan({ push: fix, resolves: ['thread-1'] }, live);
      const fake = makeGitHubFake(live, runGit);
      const refusal = ` ! [rejected]        ${fix} -> feat/read (stale info)`;

      const moveBranchBeforePush: RunGit = (gitArguments, environment) => {
        if (gitArguments[0] !== 'push') {
          return fake.runGit(gitArguments, environment);
        }

        changeDetails(fake, { headRefOid: rebasedHead });

        throw new GitCommandError({
          message: `To https://github.com/sQVe/fyr\n${refusal}`,
          exitStatus: 1,
          isToolMissing: false,
        });
      };

      const result = yield* publishWithLock(
        planPath,
        digest,
        effectsWith(fake.runGh, moveBranchBeforePush),
      );

      expect(summarize(result)).toMatchObject({
        outcome: 'halted',
        reports: ['push not sent', 'resolve not sent'],
      });
    }),
  );

  it.effect('reads a reply again when gh fails with the words of a refused lease', () =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();
      const { planPath, digest } = writePlan({ replies: [reply] }, gitHub);
      const fake = makeGitHubFake(gitHub, runGit);
      const message = ' ! [rejected]        main -> main (stale info)';

      const failReply: RunGh = (ghArguments) => {
        if (ghArguments.some((argument) => argument.includes('addPullRequestReviewThreadReply('))) {
          throw new GhCommandError({ message, exitStatus: 1 });
        }

        return fake.runGh(ghArguments);
      };

      const result = yield* publishWithLock(planPath, digest, effectsWith(failReply, fake.runGit));

      expect(summarize(result)).toEqual({
        outcome: 'halted',
        reports: ['reply unknown'],
        reason: message,
        stop: 'unknown',
      });
    }),
  );

  it.effect('reports a push as unknown when the pull request cannot be read after it', () =>
    Effect.gen(function* () {
      const { runGit, head: pullRequestHead, fix } = makeHistory();
      const live = { ...gitHub, details: { headRefOid: pullRequestHead } };
      const { planPath, digest } = writePlan({ push: fix, resolves: ['thread-1'] }, live);
      const fake = makeGitHubFake(live, runGit);
      const failure = 'gh: HTTP 502: Bad Gateway';

      const failReadAfterPush: RunGh = (ghArguments) => {
        if (isDetailsRead(ghArguments) && hasPushed(fake)) {
          throw new GhCommandError({ message: failure, exitStatus: 1 });
        }

        return fake.runGh(ghArguments);
      };

      const result = yield* publishWithLock(
        planPath,
        digest,
        effectsWith(failReadAfterPush, fake.runGit),
      );

      expect(summarize(result)).toEqual({
        outcome: 'halted',
        reports: ['push unknown', 'resolve not sent'],
        reason: failure,
        stop: 'unknown',
      });

      expect(fake.applied).toEqual([`push ${fix}`]);
    }),
  );

  it.effect('reports a push as unknown when a read after it dies', () =>
    Effect.gen(function* () {
      const { runGit, head: pullRequestHead, fix } = makeHistory();
      const live = { ...gitHub, details: { headRefOid: pullRequestHead } };
      const { planPath, digest } = writePlan({ push: fix, resolves: ['thread-1'] }, live);
      const fake = makeGitHubFake(live, runGit);
      const defect = 'gh printed no JSON';

      const dieOnReadAfterPush: RunGh = (ghArguments) => {
        if (isDetailsRead(ghArguments) && hasPushed(fake)) {
          throw new Error(defect);
        }

        return fake.runGh(ghArguments);
      };

      const result = yield* publishWithLock(
        planPath,
        digest,
        effectsWith(dieOnReadAfterPush, fake.runGit),
      );

      expect(summarize(result)).toEqual({
        outcome: 'halted',
        reports: ['push unknown', 'resolve not sent'],
        reason: defect,
        stop: 'unknown',
      });
    }),
  );

  it.effect('sends no push after the pull request closed', () =>
    Effect.gen(function* () {
      const { runGit, head: pullRequestHead, fix } = makeHistory();
      const live = { ...gitHub, details: { headRefOid: pullRequestHead } };
      const { planPath, digest } = writePlan({ push: fix, resolves: ['thread-1'] }, live);
      const fake = makeGitHubFake(live, runGit);

      const closeAtRemoteRead: RunGit = (gitArguments, environment) => {
        if (gitArguments[0] === 'ls-remote') {
          changeDetails(fake, { state: 'CLOSED' });
        }

        return fake.runGit(gitArguments, environment);
      };

      const result = yield* publishWithLock(
        planPath,
        digest,
        effectsWith(fake.runGh, closeAtRemoteRead),
      );

      expect(summarize(result)).toEqual({
        outcome: 'halted',
        reports: ['push not sent', 'resolve not sent'],
        reason: 'the pull request is closed',
        stop: 'drift',
      });

      expect(fake.writeCalls).toBe(0);
    }),
  );

  it.effect('reads the pull request after the target of a write, right before the write', () =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();
      const { planPath, digest } = writePlan({ body: 'New body.', replies: [reply] }, gitHub);
      const fake = makeGitHubFake(gitHub, runGit);
      const calls: string[] = [];

      const runGh: RunGh = (ghArguments) => {
        const query = ghArguments.find((argument) => argument.startsWith('query=')) ?? '';
        const writeCalls = fake.writeCalls;
        const output = fake.runGh(ghArguments);
        const readKind = query.includes('reviewThreads(') ? 'threads' : 'other';
        const isWrite = fake.writeCalls > writeCalls;

        const kind = isWrite ? 'write' : readKind;

        calls.push(kind);

        return output;
      };

      yield* publishWithLock(planPath, digest, effectsWith(runGh, fake.runGit));

      expect(calls.slice(calls.indexOf('write') + 1)).toEqual(['threads', 'other', 'write']);
    }),
  );

  it.effect('reports a body that landed after a lost answer as landed when the head moved', () =>
    Effect.gen(function* () {
      const { runGit, head: pullRequestHead, rebasedHead } = makeHistory();
      const live = { ...gitHub, details: { headRefOid: pullRequestHead } };
      const { planPath, digest } = writePlan({ body: 'New body.', replies: [reply] }, live);
      const fake = makeGitHubFake(live, runGit);

      fake.failure = { at: 0, kind: 'lostAfter' };

      fake.afterWrite = () => {
        changeDetails(fake, { headRefOid: rebasedHead });
      };

      const result = yield* publishWithLock(planPath, digest, effectsWith(fake.runGh, fake.runGit));

      expect(summarize(result)).toEqual({
        outcome: 'halted',
        reports: ['body landed', 'reply not sent'],
        reason: lostAnswer,
        stop: 'failed-call',
      });
    }),
  );

  it.effect(
    'ends as published when a write landed after a lost answer and the rest are in place',
    () =>
      Effect.gen(function* () {
        const { runGit } = makeHistory();
        const ownReply = { ...reviewComment('comment-2', account('sQVe')), body: reply.body };
        const answered = { threads: [{ ...thread, comments: page([threadComment, ownReply]) }] };
        const { planPath, digest } = writePlan({ body: 'New body.', replies: [reply] }, gitHub);
        const fake = makeGitHubFake(answered, runGit);

        fake.failure = { at: 0, kind: 'lostAfter' };

        const result = yield* publishWithLock(
          planPath,
          digest,
          effectsWith(fake.runGh, fake.runGit),
        );

        expect(summarize(result)).toEqual({
          outcome: 'published',
          reports: ['body landed', 'reply already'],
        });
      }),
  );

  it.effect('reports a failed reply as unknown when its thread cannot be read again', () =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();
      const { planPath, digest } = writePlan({ replies: [reply] }, gitHub);
      const fake = makeGitHubFake(gitHub, runGit);
      const runGh = failThreadReadAfter(2, fake);

      fake.failure = { at: 0, kind: 'lost' };

      expect(
        summarize(yield* publishWithLock(planPath, digest, effectsWith(runGh, fake.runGit))),
      ).toEqual({
        outcome: 'halted',
        reports: ['reply unknown'],
        reason: lostAnswer,
        stop: 'unknown',
      });
    }),
  );

  it.effect('reports a failed reply as unknown when the read of its thread dies', () =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();
      const { planPath, digest } = writePlan({ replies: [reply] }, gitHub);
      const fake = makeGitHubFake(gitHub, runGit);
      const runGh = failThreadReadAfter(2, fake, crash);

      fake.failure = { at: 0, kind: 'lost' };

      expect(
        summarize(yield* publishWithLock(planPath, digest, effectsWith(runGh, fake.runGit))),
      ).toEqual({
        outcome: 'halted',
        reports: ['reply unknown'],
        reason: lostAnswer,
        stop: 'unknown',
      });
    }),
  );

  it.effect('reports a failed reply as unknown when its thread changed in another way', () =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();
      const { planPath, digest } = writePlan({ replies: [reply] }, gitHub);
      const fake = makeGitHubFake(gitHub, runGit);

      fake.failure = { at: 0, kind: 'lostAfter' };

      fake.afterWrite = () => {
        addThreadComment(fake, reviewComment('comment-3', account('mallory')));
      };

      expect(
        summarize(yield* publishWithLock(planPath, digest, effectsWith(fake.runGh, fake.runGit))),
      ).toEqual({
        outcome: 'halted',
        reports: ['reply unknown'],
        reason: lostAnswer,
        stop: 'unknown',
      });
    }),
  );
});
