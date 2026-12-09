import { readFileSync } from 'node:fs';

import { it } from '@effect/vitest';
import { Effect } from 'effect';
import type { PlatformError } from 'effect';
import { describe, expect } from 'vitest';

import type { FeedbackGitHub } from '../../../../tests/feedbackGh.ts';
import { makeGitHubFake } from '../../../../tests/feedbackGitHub.ts';
import type { FailureKind, GitHubFake } from '../../../../tests/feedbackGitHub.ts';
import { makeHistory, publishWithLock, writePlan } from '../../../../tests/feedbackPublish.ts';
import {
  account,
  actionsCheckRun,
  bot,
  page,
  reviewComment,
  reviewThread,
} from '../../../../tests/feedbackResponse.ts';
import type { RunGit } from '../../git.ts';
import type { PublishLockError, PublishResult } from './publish.ts';

// Each write is known by its kind and its target: the head branch, the body, the job of a run, the
// reply in a thread, the summary comment or the resolve of a thread. A write call may repeat only
// when GitHub did not apply the earlier one.
//
// Whatever write call fails in a first publish, that publish and a second one apply each planned
// write once, in the order of one clean publish, and leave GitHub in the same state.

interface Scenario {
  name: string;
  gitHub: FeedbackGitHub;
  plan: Record<string, unknown>;
}

interface Failure {
  at: number;
  kind: FailureKind;
}

type GitAnswer = { kind: 'output'; output: string } | { kind: 'error'; error: unknown };

type History = ReturnType<typeof makeHistory>;

const runId = 47_669_376_169;
const jobId = 146_144_666_842;

const threadBy = (id: string, author: Record<string, unknown>) =>
  reviewThread(id, page([reviewComment(`${id}-comment`, author)]));

const threads = [
  threadBy('thread-1', account('octocat')),
  threadBy('thread-2', bot('copilot')),
  threadBy('thread-3', account('octocat')),
];

const makeScenarios = ({ head, fix }: History): Scenario[] => {
  const pushed = { headRefOid: head };
  const fixed = `Fixed in \`${fix.slice(0, 7)}\`.`;

  return [
    {
      name: 'an approved plan with a push and every other write',
      gitHub: { details: pushed, threads, comments: [] },
      plan: {
        push: fix,
        body: 'New body.',
        replies: [
          { threadId: 'thread-1', body: 'Done.' },
          { threadId: 'thread-2', body: 'Not worth changing.' },
        ],
        summaryComment: 'Thanks for the review.',
        resolves: ['thread-2', 'thread-3'],
      },
    },
    {
      name: 'an approved plan with a rerun',
      gitHub: {
        threads,
        checks: [actionsCheckRun('Check', 'FAILURE')],
        jobs: { [jobId]: { run_attempt: 1 } },
        runAttempts: { [runId]: 1 },
      },
      plan: {
        body: 'New body.',
        reruns: [{ runId, jobId }],
        replies: [{ threadId: 'thread-1', body: 'Done.' }],
        resolves: ['thread-1'],
      },
    },
    {
      name: 'a validated plan',
      gitHub: { details: pushed, threads, permissions: { octocat: 'write' } },
      plan: {
        mode: 'validated',
        push: fix,
        replies: [
          { threadId: 'thread-1', body: fixed },
          { threadId: 'thread-2', body: fixed },
        ],
        resolves: ['thread-1', 'thread-2'],
      },
    },
  ];
};

const failureKinds: FailureKind[] = ['refused', 'lost', 'lostAfter'];

// The fake answers every push from memory, so no publish changes the history, and each git call
// gets the same answer every time. A real git process for each of hundreds of calls per scenario
// makes the test slower than its timeout when the whole suite runs.
const rememberGitAnswers = (runGit: RunGit): RunGit => {
  const answers = new Map<string, GitAnswer>();

  const askGit = (gitArguments: string[], environment?: NodeJS.ProcessEnv): GitAnswer => {
    try {
      return { kind: 'output', output: runGit(gitArguments, environment) };
    } catch (error) {
      return { kind: 'error', error };
    }
  };

  return (gitArguments, environment) => {
    const key = JSON.stringify([gitArguments, environment]);
    const answer = answers.get(key) ?? askGit(gitArguments, environment);

    answers.set(key, answer);

    if (answer.kind === 'error') {
      throw answer.error;
    }

    return answer.output;
  };
};

const publishOnce = (
  fake: GitHubFake,
  planPath: string,
  digest: string,
): Effect.Effect<PublishResult, PlatformError.PlatformError | PublishLockError> =>
  publishWithLock(planPath, digest, {
    runGh: fake.runGh,
    runGit: fake.runGit,
    readFile: (path) => readFileSync(path),
    sleep: () => undefined,
  });

// What GitHub holds and was sent after each publish, for one case.
const describeRuns = (fake: GitHubFake, results: PublishResult[]) => ({
  outcomes: results.map((result) => result.outcome),
  applied: fake.applied,
  state: fake.state,
});

describe('publishFeedback, after a failed write call', () => {
  it.effect.each([0, 1, 2])(
    'applies each write once across a second publish, in scenario %i',
    (index) =>
      Effect.gen(function* () {
        const history = makeHistory();
        const scenario = makeScenarios(history)[index];
        const runGit = rememberGitAnswers(history.runGit);

        if (scenario === undefined) {
          throw new Error(`no scenario ${index}`);
        }

        const { planPath, digest } = writePlan(scenario.plan, scenario.gitHub);
        const clean = makeGitHubFake(scenario.gitHub, runGit);
        const cleanRuns = describeRuns(clean, [yield* publishOnce(clean, planPath, digest)]);

        const failures = cleanRuns.applied.flatMap((_write, at) =>
          failureKinds.map((kind) => ({ at, kind })),
        );

        const cases = yield* Effect.forEach(failures, (failure) =>
          Effect.gen(function* () {
            const fake = makeGitHubFake(scenario.gitHub, runGit);

            fake.failure = failure;

            const first = yield* publishOnce(fake, planPath, digest);

            fake.failure = undefined;

            const second = yield* publishOnce(fake, planPath, digest);

            return { failure, ...describeRuns(fake, [first, second]) };
          }),
        );

        expect(cleanRuns.outcomes).toEqual(['published']);
        expect(cleanRuns.applied.length).toBeGreaterThanOrEqual(4);

        const lastAt = cleanRuns.applied.length - 1;

        // A last write that landed despite its lost answer leaves nothing to send.
        const findFirstOutcome = ({ at, kind }: Failure): PublishResult['outcome'] =>
          at === lastAt && kind === 'lostAfter' ? 'published' : 'halted';

        expect(cases).toEqual(
          failures.map((failure) => ({
            failure,
            outcomes: [findFirstOutcome(failure), 'published'],
            applied: cleanRuns.applied,
            state: cleanRuns.state,
          })),
        );
      }),
  );
});
