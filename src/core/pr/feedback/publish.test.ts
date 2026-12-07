import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { refuseGh, refuseGit } from '../../../../tests/cliHarness.ts';
import { makeFeedbackGh } from '../../../../tests/feedbackGh.ts';
import type { FeedbackGitHub } from '../../../../tests/feedbackGh.ts';
import { makeGitHubFake } from '../../../../tests/feedbackGitHub.ts';
import type { GitHubFake } from '../../../../tests/feedbackGitHub.ts';
import { isReadCall, makeHistory, writePlan } from '../../../../tests/feedbackPublish.ts';
import {
  account,
  actionsCheckRun,
  bot,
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
import { GhExitError } from '../gh/gh.ts';
import type { RunGh } from '../gh/gh.ts';
import { previewPublish, publishFeedback } from './publish.ts';
import type { PublishResult } from './publish.ts';

interface SavedPlan {
  document: { path: string; sha256: string };
}

const readFile = (path: string): Uint8Array => readFileSync(path);

const effectsWith = (runGh: RunGh, runGit: RunGit = refuseGit) => ({
  runGh,
  runGit,
  readFile,
  files: storeFiles,
  sleep: () => undefined,
});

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

const removeLastThreadComment = (fake: GitHubFake): void => {
  threadCommentsOf(fake).pop();
};

// A gh whose reads of the review threads fail after the first `reads` of them.
const failThreadReadAfter = (reads: number, fake: GitHubFake): RunGh => {
  let readsLeft = reads;

  return (ghArguments) => {
    const isThreadRead = ghArguments.some((argument) => argument.includes('reviewThreads('));

    if (isThreadRead) {
      if (readsLeft === 0) {
        throw new GhExitError('gh: HTTP 502: Bad Gateway', 1);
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

// Each write of a result as its kind and outcome, with the reason of a stop.
const summarize = (result: PublishResult) => {
  if (result.outcome === 'stopped') {
    return result;
  }

  const reports = result.reports.map(({ write, outcome }) => `${write.kind} ${outcome}`);

  return result.outcome === 'halted'
    ? { outcome: result.outcome, reports, reason: result.reason }
    : { outcome: result.outcome, reports };
};

const threadComment = reviewComment('comment-1', account('mallory'));
const thread = reviewThread('thread-1', page([threadComment]));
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

  test('sends every write in order, pauses between them and reports each as landed', () => {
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
    const pauses: number[] = [];
    const effects = { ...effectsWith(fake.runGh, fake.runGit), sleep: recordPauses(pauses) };

    const result = publishFeedback(planPath, digest, effects);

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

    expect(pauses).toEqual([1000, 1000, 1000, 1000]);
  });

  test('skips a write whose target holds it already, and pauses only between sent writes', () => {
    const { runGit } = makeHistory();
    const ownReply = { ...reviewComment('comment-2', account('sQVe')), body: reply.body };
    const before = { threads: [thread] };
    const { planPath, digest } = writePlan({ replies: [reply], resolves: ['thread-1'] }, before);
    const answered = { threads: [{ ...thread, comments: page([threadComment, ownReply]) }] };
    const fake = makeGitHubFake(answered, runGit);
    const pauses: number[] = [];
    const effects = { ...effectsWith(fake.runGh, fake.runGit), sleep: recordPauses(pauses) };

    expect(summarize(publishFeedback(planPath, digest, effects))).toEqual({
      outcome: 'published',
      reports: ['reply already', 'resolve landed'],
    });

    expect(fake.applied).toEqual(['resolve thread-1']);
    expect(pauses).toEqual([]);
  });

  test('stops at a target that changed after an earlier write, and lists what landed', () => {
    const { runGit } = makeHistory();
    const { planPath, digest } = writePlan({ body: 'New body.', resolves: ['thread-1'] }, gitHub);
    const fake = makeGitHubFake(gitHub, runGit);

    fake.afterWrite = () => {
      addThreadComment(fake, reviewComment('comment-2', account('mallory')));
    };

    const result = publishFeedback(planPath, digest, effectsWith(fake.runGh, fake.runGit));

    expect(summarize(result)).toEqual({
      outcome: 'halted',
      reports: ['body landed', 'resolve not sent'],
      reason: 'the comments of the thread thread-1 changed since the document was read',
    });

    expect(fake.applied).toEqual([`body ${pullRequestId} New body.`]);
  });

  test('does not resolve a thread whose planned reply is gone', () => {
    const { runGit } = makeHistory();
    const { planPath, digest } = writePlan({ replies: [reply], resolves: ['thread-1'] }, gitHub);
    const fake = makeGitHubFake(gitHub, runGit);

    fake.afterWrite = () => {
      removeLastThreadComment(fake);
    };

    const result = publishFeedback(planPath, digest, effectsWith(fake.runGh, fake.runGit));

    expect(summarize(result)).toEqual({
      outcome: 'halted',
      reports: ['reply landed', 'resolve not sent'],
      reason: 'the thread thread-1 lacks the planned reply',
    });

    expect(fake.applied).toEqual(['reply thread-1 Not worth changing.']);
  });

  test.each([
    ['refused', 'not sent', 'gh: Validation Failed (HTTP 422)'],
    ['lost', 'not sent', lostAnswer],
    ['lostAfter', 'landed', lostAnswer],
  ] as const)(
    'stops when a reply call fails as %s, and reports the reply as %s',
    (kind, outcome, reason) => {
      const { runGit } = makeHistory();
      const plan = { body: 'New body.', replies: [reply], resolves: ['thread-1'] };
      const { planPath, digest } = writePlan(plan, gitHub);
      const fake = makeGitHubFake(gitHub, runGit);

      fake.failure = { at: 1, kind };

      const result = publishFeedback(planPath, digest, effectsWith(fake.runGh, fake.runGit));

      expect(summarize(result)).toEqual({
        outcome: 'halted',
        reports: ['body landed', `reply ${outcome}`, 'resolve not sent'],
        reason,
      });

      expect(fake.writeCalls).toBe(2);
    },
  );

  test.each([
    ['refused', 'not sent'],
    ['lost', 'unknown'],
    ['lostAfter', 'landed'],
  ] as const)('reports a rerun whose call fails as %s as %s, and stops', (kind, outcome) => {
    const { runGit } = makeHistory();
    const { planPath, digest } = writePlan({ reruns: [rerun], body: 'New body.' }, rerunnable);
    const fake = makeGitHubFake(rerunnable, runGit);

    fake.failure = { at: 1, kind };

    const result = publishFeedback(planPath, digest, effectsWith(fake.runGh, fake.runGit));

    expect(summarize(result)).toMatchObject({
      outcome: 'halted',
      reports: ['body landed', `rerun ${outcome}`],
    });
  });

  test('passes on a failed read before the first write call, and sends nothing', () => {
    const { runGit } = makeHistory();
    const { planPath, digest } = writePlan({ resolves: ['thread-1'] }, gitHub);
    const fake = makeGitHubFake(gitHub, runGit);
    const runGh = failThreadReadAfter(1, fake);

    expect(() => publishFeedback(planPath, digest, effectsWith(runGh, fake.runGit))).toThrow(
      /^gh: HTTP 502: Bad Gateway$/u,
    );

    expect(fake.writeCalls).toBe(0);
  });

  test('stops on a failed read after the first write call, and lists what landed', () => {
    const { runGit } = makeHistory();
    const { planPath, digest } = writePlan({ body: 'New body.', resolves: ['thread-1'] }, gitHub);
    const fake = makeGitHubFake(gitHub, runGit);
    const runGh = failThreadReadAfter(1, fake);

    expect(summarize(publishFeedback(planPath, digest, effectsWith(runGh, fake.runGit)))).toEqual({
      outcome: 'halted',
      reports: ['body landed', 'resolve not sent'],
      reason: 'gh: HTTP 502: Bad Gateway',
    });

    expect(fake.applied).toEqual([`body ${pullRequestId} New body.`]);
  });

  test.each([
    ['moved', true],
    ['was deleted', false],
  ] as const)('sends no push when the remote branch %s after the preflight', (_name, hasHead) => {
    const { runGit, head: pullRequestHead, fix, rebasedHead } = makeHistory();
    const live = { ...gitHub, details: { headRefOid: pullRequestHead } };
    const { planPath, digest } = writePlan({ push: fix, resolves: ['thread-1'] }, live);
    const fake = makeGitHubFake(live, runGit);
    const remoteHead = hasHead ? rebasedHead : undefined;
    const remoteOutput = remoteHead === undefined ? '' : `${remoteHead}\trefs/heads/feat/read\n`;

    const readChangedRemote: RunGit = (gitArguments, environment) =>
      gitArguments[0] === 'ls-remote' ? remoteOutput : fake.runGit(gitArguments, environment);

    const result = publishFeedback(planPath, digest, effectsWith(fake.runGh, readChangedRemote));

    expect(summarize(result)).toEqual({
      outcome: 'halted',
      reports: ['push not sent', 'resolve not sent'],
      reason: `the head is ${String(remoteHead)}, and the document has ${pullRequestHead}`,
    });

    expect(fake.writeCalls).toBe(0);
  });

  test('sends no reply to a thread that another account resolved after the preflight', () => {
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

    const result = publishFeedback(planPath, digest, effectsWith(fake.runGh, fake.runGit));

    expect(summarize(result)).toEqual({
      outcome: 'halted',
      reports: ['body landed', 'reply not sent', 'resolve not sent'],
      reason: 'the thread thread-1 is resolved now, and the document has it open',
    });
  });

  test('reports a failed reply as unknown when its thread cannot be read again', () => {
    const { runGit } = makeHistory();
    const { planPath, digest } = writePlan({ replies: [reply] }, gitHub);
    const fake = makeGitHubFake(gitHub, runGit);
    const runGh = failThreadReadAfter(2, fake);

    fake.failure = { at: 0, kind: 'lost' };

    expect(summarize(publishFeedback(planPath, digest, effectsWith(runGh, fake.runGit)))).toEqual({
      outcome: 'halted',
      reports: ['reply unknown'],
      reason: lostAnswer,
    });
  });

  test('reports a failed reply as unknown when its thread changed in another way', () => {
    const { runGit } = makeHistory();
    const { planPath, digest } = writePlan({ replies: [reply] }, gitHub);
    const fake = makeGitHubFake(gitHub, runGit);

    fake.failure = { at: 0, kind: 'lostAfter' };

    fake.afterWrite = () => {
      addThreadComment(fake, reviewComment('comment-3', account('mallory')));
    };

    expect(
      summarize(publishFeedback(planPath, digest, effectsWith(fake.runGh, fake.runGit))),
    ).toEqual({ outcome: 'halted', reports: ['reply unknown'], reason: lostAnswer });
  });
});
