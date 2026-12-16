import { readdirSync } from 'node:fs';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { SecureRandom } from 'effect/crypto';
import { describe, expect } from 'vitest';

import { parseFacts } from '../../../../tests/pullRequestFacts.ts';
import {
  baseHead,
  baseTarget,
  checkRun,
  comment,
  connection,
  earlierHead,
  head,
  makePullRequestResponse,
  pullRequestId,
  pullRequestUrl,
  requiredChecksRule,
  review,
  reviewRequest,
  thread,
  threadComment,
  upToDateRule,
} from '../../../../tests/pullRequestResponse.ts';
import {
  checks,
  comparison,
  comparisonOf,
  failed,
  halfDone,
  isCompare,
  listenCalls,
  makeRecorder,
  movedBaseHead,
  onMovedBase,
  pending,
  readCount,
  ready,
  requiredRun,
  scriptGh,
  stateName,
  wait,
  waitWith,
} from '../../../../tests/waitHarness.ts';
import type { WaitRun } from '../../../../tests/waitHarness.ts';
import { makeStateFolder } from '../../../../tests/waitServices.ts';
import { takeSnapshot } from '../events.ts';
import { GhCommandError } from '../gh/gh.ts';
import { loadSnapshot, saveSnapshot } from './store.ts';
import type { WaitCondition, WaitError } from './wait.ts';

const checkOfApp = (appId: number, state: string): Record<string, unknown> => {
  const run = requiredRun('Check', state);

  run.checkSuite = { app: { databaseId: appId } };

  return run;
};

const checkOfTwoApps = (firstState: string, secondState: string): string =>
  makePullRequestResponse({
    statusCheckRollup: {
      contexts: connection([
        checkOfApp(1, firstState),
        checkOfApp(2, secondState),
        requiredRun('review / OCR review', 'pending'),
      ]),
    },
  });

const conflicting = makePullRequestResponse({
  mergeStateStatus: 'DIRTY',
  mergeable: 'CONFLICTING',
});

const skipped = makePullRequestResponse(checks('SKIPPED', 'NEUTRAL'));

const withComment = makePullRequestResponse({
  comments: { nodes: [comment('comment-1', 'alice')] },
});

// Waits as `wait` does, with a gh that never reports an event and that answers each compare of
// two base heads with the next of `compares`.
const waitOnBase = (
  folder: string,
  condition: WaitCondition,
  reads: string[],
  compares: (string | Error)[],
): Effect.Effect<WaitRun, WaitError> => {
  const run = makeRecorder();
  const addressRead = reads.slice(0, 1);
  const listens = reads.map(() => 'timeout' as const);

  const runGh = scriptGh(run, [...addressRead, ...reads], listens, compares);

  return waitWith(folder, { condition, limit: { kind: 'none' } }, run, runGh);
};

describe('waitForPullRequest', () => {
  it.effect('returns at once when the pull request is ready, and reports nothing', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* wait(folder, 'ready', [ready]);

      expect(run).toEqual({
        outcome: 'met',
        events: [],
        notices: [],
        sleeps: [],
        ghCalls: [expect.arrayContaining(['number=30']), expect.arrayContaining(['number=30'])],
        lookups: [expect.arrayContaining(['owner={owner}', 'name={repo}'])],
        elapsed: 0,
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect.each([
    { name: 'already finished', reads: [skipped], events: [] },
    {
      name: 'finish during the wait',
      reads: [pending, skipped],
      events: ['Check: neutral review / OCR review', 'Check: skipped Check', 'Checks: finished'],
    },
  ])('ends green and says that no check passed when skipped checks $name', ({ reads, events }) =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* wait(folder, 'green', reads, ['event']);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'met',
        events: [...events, 'Checks: none passed'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('says that no check passed once, after the wait for a draft with skipped checks', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const skippedDraft = makePullRequestResponse({
        ...checks('SKIPPED', 'NEUTRAL'),
        isDraft: true,
      });

      const run = yield* wait(folder, 'ready', [skippedDraft, skipped], ['event']);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'met',
        events: ['Checks: none passed'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('does not say that no check passed when a skipped check passes during the wait', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const skippedDraft = makePullRequestResponse({
        ...checks('SKIPPED', 'NEUTRAL'),
        isDraft: true,
      });

      const run = yield* wait(folder, 'ready', [skippedDraft, ready], ['event']);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'met',
        events: ['Check: passed Check', 'Check: passed review / OCR review'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('says that no check passed when a conflict ends the wait', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const skippedConflict = makePullRequestResponse({
        ...checks('SKIPPED', 'NEUTRAL'),
        mergeStateStatus: 'DIRTY',
        mergeable: 'CONFLICTING',
      });

      const run = yield* wait(folder, 'green', [skippedConflict]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'needs-action',
        events: ['Merge state: DIRTY', 'Checks: none passed'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('does not say that no check passed when one passed beside a skipped one', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const partlySkipped = makePullRequestResponse(checks('SUCCESS', 'SKIPPED'));

      const run = yield* wait(folder, 'green', [partlySkipped]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({ outcome: 'met', events: [] });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('listens for an event of the pull request, then reads it again', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* wait(folder, 'ready', [pending, ready], ['event']);

      expect({ outcome: run.outcome, events: run.events, sleeps: run.sleeps }).toEqual({
        outcome: 'met',
        events: ['Check: passed Check', 'Check: passed review / OCR review', 'Checks: finished'],
        sleeps: [],
      });

      expect(run.ghCalls.map((ghArguments) => ghArguments[0])).toEqual([
        'api',
        'api',
        'event',
        'api',
      ]);

      expect(listenCalls(run)).toEqual([
        expect.arrayContaining(['listen', '--resource', pullRequestUrl, '--timeout', '60s']),
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reads the pull request again after gh listened for the whole timeout', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* wait(folder, 'ready', [pending, pending, ready], ['timeout', 'timeout']);

      expect({ outcome: run.outcome, reads: readCount(run), sleeps: run.sleeps }).toEqual({
        outcome: 'met',
        reads: 4,
        sleeps: [],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports an event that needs nothing and keeps waiting', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* wait(
        folder,
        'ready',
        [pending, halfDone, halfDone, ready],
        ['event', 'event', 'event'],
      );

      expect({ outcome: run.outcome, events: run.events, reads: readCount(run) }).toEqual({
        outcome: 'met',
        events: ['Check: passed Check', 'Check: passed review / OCR review', 'Checks: finished'],
        reads: 5,
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('stops with needs action when a required check fails', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* wait(folder, 'ready', [pending, failed], ['event']);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'needs-action',
        events: ['Check: failed Check'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('stops with needs action for a new comment, also when the pull request is ready', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* wait(folder, 'any-change', [pending, withComment], ['event']);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'needs-action',
        events: [
          'Check: passed Check',
          'Check: passed review / OCR review',
          'Checks: finished',
          'Comment: alice',
        ],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('stops when the pull request merges, before it looks at what needs action', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const merged = makePullRequestResponse({
        state: 'MERGED',
        comments: { nodes: [comment('comment-1', 'alice')] },
      });

      const run = yield* wait(folder, 'ready', [pending, merged], ['event']);

      expect(run.outcome).toBe('merged');
      expect(run.events).toContain('State: merged');
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports a pull request that was merged before the first watcher started', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* wait(folder, 'any-change', [makePullRequestResponse({ state: 'MERGED' })]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'merged',
        events: ['State: merged'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('stops when the pull request closes without a merge', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const closed = makePullRequestResponse({ state: 'CLOSED' });

      const run = yield* wait(folder, 'ready', [pending, closed], ['event']);

      expect(run.outcome).toBe('closed');
      expect(run.events).toContain('State: closed');
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'stops for a closed pull request that an earlier watcher reported, and repeats nothing',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        const closed = makePullRequestResponse({ state: 'CLOSED' });
        yield* wait(folder, 'ready', [closed]);

        const run = yield* wait(folder, 'ready', [closed]);

        expect({ outcome: run.outcome, events: run.events }).toEqual({
          outcome: 'closed',
          events: [],
        });
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('waits for green checks only, whatever else keeps the pull request from ready', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const draft = makePullRequestResponse({ isDraft: true, mergeStateStatus: 'BLOCKED' });

      const run = yield* wait(folder, 'green', [draft]);

      expect(run.outcome).toBe('met');
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('stops when only an optional check is pending and readiness is requested', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const optionalPending = makePullRequestResponse({
        baseRef: { target: baseTarget, branchProtectionRule: null, rules: connection([]) },
        statusCheckRollup: { contexts: connection([checkRun('Mutation', 'IN_PROGRESS', null)]) },
      });

      const run = yield* wait(folder, 'ready', [optionalPending]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({ outcome: 'met', events: [] });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('does not stop with needs action when an optional check fails', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const optionalFailed = makePullRequestResponse({
        baseRef: { target: baseTarget, branchProtectionRule: null, rules: connection([]) },
        mergeStateStatus: 'UNSTABLE',
        statusCheckRollup: { contexts: connection([checkRun('Mutation', 'COMPLETED', 'FAILURE')]) },
      });

      const run = yield* wait(folder, 'ready', [optionalFailed]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'met',
        events: [],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('waits for optional checks to pass before green', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const baseRef = { target: baseTarget, branchProtectionRule: null, rules: connection([]) };

      const optionalPending = makePullRequestResponse({
        baseRef,
        statusCheckRollup: { contexts: connection([checkRun('Mutation', 'IN_PROGRESS', null)]) },
      });

      const optionalPassed = makePullRequestResponse({
        baseRef,
        statusCheckRollup: { contexts: connection([checkRun('Mutation', 'COMPLETED', 'SUCCESS')]) },
      });

      const run = yield* wait(folder, 'green', [optionalPending, optionalPassed], ['event']);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'met',
        events: ['Check: passed Mutation', 'Checks: finished'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('does not count a draft as ready', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const draft = makePullRequestResponse({ isDraft: true });

      const run = yield* wait(folder, 'ready', [draft, ready], ['timeout']);

      expect({ outcome: run.outcome, reads: readCount(run) }).toEqual({ outcome: 'met', reads: 3 });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('waits for the first event of any kind, also when the pull request is ready', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const moved = makePullRequestResponse({ headRefOid: earlierHead });

      const run = yield* wait(folder, 'any-change', [ready, ready, moved], ['timeout', 'event']);

      expect({ outcome: run.outcome, events: run.events, reads: readCount(run) }).toEqual({
        outcome: 'met',
        events: [
          `Head: ${earlierHead}`,
          'Check: passed Check',
          'Check: passed review / OCR review',
          'Checks: finished',
        ],
        reads: 4,
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('saves what each read found, so the next watcher does not repeat an old comment', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      yield* wait(folder, 'ready', [pending, withComment], ['event']);

      const facts = parseFacts(withComment);

      expect(yield* loadSnapshot(folder, pullRequestId)).toEqual(takeSnapshot(facts));

      const run = yield* wait(folder, 'ready', [withComment]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({ outcome: 'met', events: [] });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'stops at the first read for a check that failed before any watcher ran, and names it',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();

        const run = yield* wait(folder, 'ready', [failed]);

        expect(run).toMatchObject({
          outcome: 'needs-action',
          events: ['Check: failed Check'],
          ghCalls: [expect.arrayContaining(['number=30']), expect.arrayContaining(['number=30'])],
        });
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('stops with needs action for a branch that is behind and cannot merge', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const behindAndConflicting = makePullRequestResponse({
        mergeStateStatus: 'BEHIND',
        mergeable: 'CONFLICTING',
      });

      const run = yield* wait(folder, 'ready', [behindAndConflicting, ready], ['timeout']);

      expect(run.outcome).toBe('needs-action');
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('names the conflict of a branch that GitHub cannot merge under a clean state', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const cleanAndConflicting = makePullRequestResponse({ mergeable: 'CONFLICTING' });

      const run = yield* wait(folder, 'ready', [cleanAndConflicting]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'needs-action',
        events: ['Mergeable: CONFLICTING'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('names at the first read each app whose check of one name failed', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* wait(folder, 'ready', [checkOfTwoApps('FAILURE', 'FAILURE')]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'needs-action',
        events: ['Check: failed Check', 'Check: failed Check'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'names the failed check of one app beside the check of another app that fails now',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        yield* wait(folder, 'ready', [checkOfTwoApps('FAILURE', 'pending')]);

        const run = yield* wait(folder, 'ready', [checkOfTwoApps('FAILURE', 'FAILURE')]);

        expect({ outcome: run.outcome, events: run.events }).toEqual({
          outcome: 'needs-action',
          events: ['Check: failed Check', 'Check: failed Check'],
        });
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('stops again after a restart while the check still fails, and names it again', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      yield* wait(folder, 'ready', [pending, failed], ['event']);

      const run = yield* wait(folder, 'ready', [failed]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'needs-action',
        events: ['Check: failed Check'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('stops for a conflict, also when the condition holds', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* wait(folder, 'green', [conflicting]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'needs-action',
        events: ['Merge state: DIRTY'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('stops for a branch that is behind while a rule requires an up-to-date branch', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const behind = makePullRequestResponse({
        mergeStateStatus: 'BEHIND',
        baseRef: {
          target: baseTarget,
          branchProtectionRule: null,
          rules: connection([requiredChecksRule('Check', 'review / OCR review'), upToDateRule]),
        },
      });

      const run = yield* wait(folder, 'ready', [behind]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'needs-action',
        events: ['Merge state: BEHIND'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'holds ready for a branch that is behind while no rule requires an up-to-date one',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        const behind = makePullRequestResponse({ mergeStateStatus: 'BEHIND' });
        const draft = makePullRequestResponse({ isDraft: true });

        const run = yield* wait(folder, 'ready', [behind, draft], ['timeout']);

        expect({ outcome: run.outcome, events: run.events }).toEqual({
          outcome: 'met',
          events: [],
        });
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'reports a move of the base branch that touches a file of the pull request, and keeps waiting',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        const reads = [pending, onMovedBase(checks('pending', 'pending')), onMovedBase()];

        const run = yield* waitOnBase(folder, 'ready', reads, [
          comparison('src/cli.ts', 'package.json'),
        ]);

        expect({ outcome: run.outcome, events: run.events }).toEqual({
          outcome: 'met',
          events: [
            'Base: moved, touches 1 files',
            'Check: passed Check',
            'Check: passed review / OCR review',
            'Checks: finished',
          ],
        });

        expect(run.ghCalls.filter(isCompare)).toEqual([
          ['api', `repos/sQVe/fyr/compare/${baseHead}...${movedBaseHead}?per_page=1`],
        ]);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports a base branch that lost commits which touch a file of the pull request', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const compares = [comparisonOf('behind'), comparison('src/cli.ts', 'package.json')];

      const run = yield* waitOnBase(folder, 'any-change', [ready, onMovedBase()], compares);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'met',
        events: ['Base: moved, touches 1 files'],
      });

      expect(run.ghCalls.filter(isCompare)).toEqual([
        ['api', `repos/sQVe/fyr/compare/${baseHead}...${movedBaseHead}?per_page=1`],
        ['api', `repos/sQVe/fyr/compare/${movedBaseHead}...${baseHead}?per_page=1`],
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'reports a move without a count when gh prints a compare that cannot be read, and saves the new base head',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        const withoutFiles = JSON.stringify({ status: 'ahead' });

        const run = yield* waitOnBase(folder, 'any-change', [ready, onMovedBase()], [withoutFiles]);

        expect({ outcome: run.outcome, events: run.events }).toEqual({
          outcome: 'met',
          events: ['Base: moved'],
        });

        expect((yield* loadSnapshot(folder, pullRequestId))?.baseHead).toBe(movedBaseHead);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'reports a move without a count and compares nothing when GitHub has no list of the files of the pull request',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        const withoutFiles = makePullRequestResponse({ files: null });

        const run = yield* waitOnBase(
          folder,
          'any-change',
          [withoutFiles, onMovedBase({ files: null })],
          [],
        );

        expect({
          outcome: run.outcome,
          events: run.events,
          compares: run.ghCalls.filter(isCompare),
        }).toEqual({ outcome: 'met', events: ['Base: moved'], compares: [] });
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('ends a wait for any change with a move of the base branch', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* waitOnBase(
        folder,
        'any-change',
        [ready, onMovedBase()],
        [comparison('src/cli.ts')],
      );

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'met',
        events: ['Base: moved, touches 1 files'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'keeps waiting after a move of the base branch, also while a rule requires an up-to-date branch',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        const rules = [upToDateRule];

        const reads = [
          pending,
          onMovedBase(checks('pending', 'pending'), rules),
          onMovedBase({}, rules),
        ];

        const run = yield* waitOnBase(folder, 'ready', reads, [comparison('src/cli.ts')]);

        expect({ outcome: run.outcome, events: run.events }).toEqual({
          outcome: 'met',
          events: [
            'Base: moved, touches 1 files',
            'Check: passed Check',
            'Check: passed review / OCR review',
            'Checks: finished',
          ],
        });
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports at the start a move of the base branch from while no watcher ran', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      yield* wait(folder, 'ready', [ready]);

      const changes = comparison('docs/development.md', 'src/cli.ts');
      const run = yield* waitOnBase(folder, 'green', [onMovedBase()], [changes]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'met',
        events: ['Base: moved, touches 2 files'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('saves the base head of a move that touches no file, and compares that move once', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const pendingOnMovedBase = onMovedBase(checks('pending', 'pending'));
      const reads = [pending, pendingOnMovedBase, pendingOnMovedBase, onMovedBase()];

      const run = yield* waitOnBase(folder, 'ready', reads, [comparison('package.json')]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'met',
        events: ['Check: passed Check', 'Check: passed review / OCR review', 'Checks: finished'],
      });

      expect(run.ghCalls.filter(isCompare)).toHaveLength(1);
      expect((yield* loadSnapshot(folder, pullRequestId))?.baseHead).toBe(movedBaseHead);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'reports a move without a count when gh fails the compare, and saves the new base head',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        const failure = new GhCommandError({ message: 'gh: Not Found (HTTP 404)', exitStatus: 1 });
        const pendingOnMovedBase = onMovedBase(checks('pending', 'pending'));
        const reads = [pending, pendingOnMovedBase, pendingOnMovedBase, onMovedBase()];

        const run = yield* waitOnBase(folder, 'ready', reads, [failure]);

        expect({ outcome: run.outcome, events: run.events }).toEqual({
          outcome: 'met',
          events: [
            'Base: moved',
            'Check: passed Check',
            'Check: passed review / OCR review',
            'Checks: finished',
          ],
        });

        expect(run.ghCalls.filter(isCompare)).toHaveLength(1);
        expect((yield* loadSnapshot(folder, pullRequestId))?.baseHead).toBe(movedBaseHead);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('ends a wait for any change with a move whose compare gh fails', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const failure = new GhCommandError({ message: 'gh: Not Found (HTTP 404)', exitStatus: 1 });

      const run = yield* waitOnBase(folder, 'any-change', [ready, onMovedBase()], [failure]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'met',
        events: ['Base: moved'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'passes on a failure to start gh for the compare, and keeps the base head it saved',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();

        const failure = new GhCommandError({
          message: 'gh could not start: spawn gh ENOENT',
          exitStatus: null,
        });

        const reads = [pending, onMovedBase(checks('pending', 'pending'))];

        const stop = yield* Effect.flip(waitOnBase(folder, 'ready', reads, [failure]));

        expect(stop).toEqual(failure);
        expect((yield* loadSnapshot(folder, pullRequestId))?.baseHead).toBe(baseHead);
        expect(readdirSync(folder)).toEqual([stateName]);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect.each([
    { reported: 'MERGED', outcome: 'merged', events: ['State: merged'] },
    { reported: 'CLOSED', outcome: 'closed', events: ['State: closed'] },
  ])(
    'names no problem of a pull request that GitHub reports as $reported',
    ({ reported, outcome, events }) =>
      Effect.gen(function* () {
        const folder = makeStateFolder();

        const ended = makePullRequestResponse({
          ...checks('FAILURE', 'FAILURE'),
          state: reported,
          mergeStateStatus: 'DIRTY',
        });

        const run = yield* wait(folder, 'ready', [ended]);

        expect({ outcome: run.outcome, events: run.events }).toEqual({ outcome, events });
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports at the start what arrived while no watcher ran', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const earlier = parseFacts(makePullRequestResponse({ headRefOid: earlierHead }));
      yield* saveSnapshot(folder, pullRequestId, takeSnapshot(earlier));

      const run = yield* wait(folder, 'ready', [withComment]);

      expect(run).toMatchObject({
        outcome: 'needs-action',
        events: [
          `Head: ${head}`,
          'Check: passed Check',
          'Check: passed review / OCR review',
          'Checks: finished',
          'Bot review: this-head copilot-pull-request-reviewer',
          'Comment: alice',
        ],
        ghCalls: [expect.arrayContaining(['number=30']), expect.arrayContaining(['number=30'])],
      });
    }).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, SecureRandom.layerWebCrypto))),
  );

  it.effect(
    'reports the review of a bot once the bot is asked no longer, when the review arrived while the bot was asked',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        const bot = 'copilot-pull-request-reviewer';
        const reviewRequests = connection([reviewRequest('Bot', bot)]);
        const asked = makePullRequestResponse({ reviews: connection([]), reviewRequests });
        const reviews = connection([review('Bot', bot, 'COMMENTED', head)]);
        const askedAfterReview = makePullRequestResponse({ reviews, reviewRequests });

        const firstRun = yield* wait(folder, 'ready', [asked, askedAfterReview], ['timeout']);
        const secondRun = yield* wait(folder, 'ready', [ready]);

        expect([firstRun, secondRun]).toMatchObject([
          { outcome: 'needs-action', events: [`Review: COMMENTED ${bot}`] },
          { outcome: 'met', events: [`Bot review: this-head ${bot}`] },
        ]);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports no review of a bot for a reply that the bot wrote while it was asked', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const bot = 'copilot-pull-request-reviewer';
      const reviewRequests = connection([reviewRequest('Bot', bot)]);
      const replyReview = { ...review('Bot', bot, 'COMMENTED', head), id: 'review-of-reply' };

      const reviewThreads = connection([
        thread(true, [
          threadComment('thread-1', 'sQVe', null, 'review-of-thread'),
          threadComment('reply-1', bot, 'thread-1', 'review-of-reply'),
        ]),
      ]);

      const replied = { reviews: connection([replyReview]), reviewThreads };
      const asked = makePullRequestResponse({ reviews: connection([]), reviewRequests });
      const askedAfterReply = makePullRequestResponse({ ...replied, reviewRequests });
      const cleared = makePullRequestResponse(replied);

      const firstRun = yield* wait(folder, 'ready', [asked, askedAfterReply], ['timeout']);
      const secondRun = yield* wait(folder, 'ready', [cleared]);

      expect([firstRun, secondRun]).toMatchObject([
        { outcome: 'needs-action', events: [`Reply: ${bot}`] },
        { outcome: 'met', events: [] },
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});
