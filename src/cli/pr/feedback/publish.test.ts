import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { it } from '@effect/vitest';
import { Console, Effect, FileSystem } from 'effect';
import { SecureRandom } from 'effect/crypto';
import { describe, expect } from 'vitest';

import {
  refuseGh,
  refuseGit,
  refusingEffects,
  runCliEffect,
  unusedPaths,
  usage,
  withCliServices,
} from '../../../../tests/cliHarness.ts';
import { makeFeedbackGh } from '../../../../tests/feedbackGh.ts';
import type { FeedbackGitHub } from '../../../../tests/feedbackGh.ts';
import { makeGitHubFake } from '../../../../tests/feedbackGitHub.ts';
import { isReadCall, makeHistory, writePlan } from '../../../../tests/feedbackPublish.ts';
import { account, page, reviewComment, reviewThread } from '../../../../tests/feedbackResponse.ts';
import { withGh } from '../../../../tests/ghService.ts';
import { withGit } from '../../../../tests/gitService.ts';
import { failFileCall, failLockRemoval, withLockFiles } from '../../../../tests/lockFiles.ts';
import type { ChangeFiles } from '../../../../tests/lockFiles.ts';
import { pullRequestId, pullRequestUrl } from '../../../../tests/pullRequestResponse.ts';
import { withTime } from '../../../../tests/waitServices.ts';
import type { RunGit } from '../../../core/git.ts';
import type { RunGh } from '../../../core/pr/gh/gh.ts';
import { runCli } from '../../cli.ts';

// Runs a publish on the files that `changeFiles` makes of the real ones. Its pauses return at once.
const runPublish = (
  publishArguments: string[],
  runGh = refuseGh,
  runGit = refuseGit,
  changeFiles: ChangeFiles = (files) => files,
) =>
  runCliEffect(['pr', 'feedback', 'publish', ...publishArguments], unusedPaths, { runGh }).pipe(
    Effect.updateService(FileSystem.FileSystem, changeFiles),
    withGit(runGit),
    withTime({ now: () => 0, sleep: () => undefined }),
    withCliServices,
  );

// Runs a publish on a console whose stderr throws, as on a full disk. The stderr report of a
// bad argument goes there too. `stdout` joins each line that the console logged.
const publishWithFullStderr = (
  publishArguments: string[],
  runGh: RunGh,
  runGit: RunGit,
  changeFiles: ChangeFiles = (files) => files,
) =>
  Effect.gen(function* () {
    const lines: string[] = [];

    const fullStderr: Console.Console = {
      ...globalThis.console,
      log: (text: string) => {
        lines.push(text);
      },
      error: () => {
        throw new Error('ENOSPC: no space left on device, write');
      },
    };

    const exitCode = yield* runCli(
      ['pr', 'feedback', 'publish', ...publishArguments],
      unusedPaths,
      refusingEffects,
    ).pipe(
      Effect.provideService(Console.Console, fullStderr),
      withLockFiles(changeFiles),
      withGh(runGh),
      withGit(runGit),
      withTime({ now: () => 0, sleep: () => undefined }),
      withCliServices,
      Effect.provide(SecureRandom.layerWebCrypto),
    );

    return { exitCode, stdout: lines.join('\n') };
  });

const gitReadCommands = new Set(['rev-parse', 'merge-base', 'config']);

const recordGitWrites =
  (runGit: RunGit, writes: string[][]): RunGit =>
  (gitArguments) => {
    const command = gitArguments[0] === '--no-replace-objects' ? gitArguments[1] : gitArguments[0];

    if (gitReadCommands.has(command ?? '')) {
      return runGit(gitArguments);
    }

    writes.push(gitArguments);

    return refuseGit(gitArguments);
  };

const thread = reviewThread('thread-1', page([reviewComment('comment-1', account('octocat'))]));
const gitHub: FeedbackGitHub = { threads: [thread] };
const reply = { threadId: 'thread-1', body: 'Not worth changing.' };
const digest = 'd'.repeat(64);

// Files that cannot make a lock, as when the folder takes no new links.
const unlinkable: ChangeFiles = (files) => ({
  ...files,
  link: (existingPath) =>
    Effect.fail(failFileCall('link', existingPath, 'EACCES: permission denied')),
});

describe('fyr pr feedback publish --dry-run', () => {
  it.effect('prints each write and the digest of the plan, sends nothing and exits 0', () =>
    Effect.gen(function* () {
      const { planPath, digest: planDigest } = writePlan(
        { replies: [reply], resolves: ['thread-1'] },
        gitHub,
      );

      const calls: string[][] = [];

      const result = yield* runPublish([planPath, '--dry-run'], makeFeedbackGh(gitHub, calls));

      expect(result).toEqual({
        exitCode: 0,
        stdout: [
          'Dry run: wrote nothing.',
          `Pull request: ${pullRequestUrl}`,
          'Reply: planned thread-1 src/cli.ts:12',
          '  Not worth changing.',
          'Resolve: planned thread-1 src/cli.ts:12',
          `Digest: ${planDigest}`,
          'Result: previewed',
          '',
        ].join('\n'),
        stderr: '',
      });

      expect(calls.filter((call) => !isReadCall(call))).toEqual([]);
    }),
  );

  it.effect('prints the drift and exits 1 when a target changed', () =>
    Effect.gen(function* () {
      const { planPath } = writePlan({ replies: [reply] }, gitHub);

      const result = yield* runPublish(['--dry-run', planPath], makeFeedbackGh({ threads: [] }));

      expect(result).toEqual({
        exitCode: 1,
        stdout: 'Drift: the thread thread-1 is gone\nResult: drift\n',
        stderr: 'fyr: pr feedback publish wrote nothing\n',
      });
    }),
  );

  it.effect('names what is wrong with a plan and exits 2', () =>
    Effect.gen(function* () {
      const { planPath } = writePlan({ mode: 'approved' }, gitHub);

      expect(yield* runPublish([planPath, '--dry-run'])).toEqual({
        exitCode: 2,
        stdout: 'Result: could-not-run\n',
        stderr: 'fyr: pr feedback publish stopped: plan has the unknown key mode\n',
      });
    }),
  );
});

describe('fyr pr feedback publish writes', () => {
  it.effect.each(['inline reply', 'top-level comment', 'mixed plan'] as const)(
    'requires draft approval and sends nothing: %s',
    (kind) =>
      Effect.gen(function* () {
        const { runGit, head, fix } = makeHistory();
        const before = { ...gitHub, details: { headRefOid: head } };

        const plans = {
          'inline reply': { replies: [reply] },
          'top-level comment': { summaryComment: 'Both points are fixed.' },
          'mixed plan': { push: fix, replies: [reply], resolves: ['thread-1'] },
        };

        const { planPath, digest: previewed } = writePlan(plans[kind], before);
        const fake = makeGitHubFake(before, runGit);

        const result = yield* runPublish(
          [planPath, '--sha256', previewed],
          fake.runGh,
          fake.runGit,
        );

        expect(result).toEqual({
          exitCode: 1,
          stdout:
            'Needs approval: show the drafts to the owner and get explicit acceptance before ' +
            'using --approved-sha256\nResult: needs-approval\n',
          stderr: 'fyr: pr feedback publish wrote nothing\n',
        });

        expect(fake.writeCalls).toBe(0);
      }),
  );

  it.effect('refuses a plan that was edited after its preview, and exits 2', () =>
    Effect.gen(function* () {
      const { planPath, digest: previewed } = writePlan({ replies: [reply] }, gitHub);

      writeFileSync(planPath, '{}');

      const result = yield* runPublish([planPath, '--sha256', previewed]);

      expect(result).toEqual({
        exitCode: 2,
        stdout: 'Result: could-not-run\n',
        stderr:
          `fyr: pr feedback publish stopped: the plan ${planPath} has the digest ` +
          '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a, and the given digest ' +
          `is ${previewed}; preview the plan again\n`,
      });
    }),
  );

  it.effect('prints the drift, sends nothing and exits 1 when a target changed', () =>
    Effect.gen(function* () {
      const { repository, runGit } = makeHistory();
      const { planPath, digest: previewed } = writePlan({ replies: [reply] }, gitHub);
      const calls: string[][] = [];

      const result = yield* runPublish(
        ['--approved-sha256', previewed, planPath],
        makeFeedbackGh({ threads: [] }, calls),
        runGit,
      );

      expect(result).toEqual({
        exitCode: 1,
        stdout: 'Drift: the thread thread-1 is gone\nResult: drift\n',
        stderr: 'fyr: pr feedback publish wrote nothing\n',
      });

      expect(calls.filter((call) => !isReadCall(call))).toEqual([]);
      expect(readdirSync(join(repository.folder, '.git/fyr/pr-feedback'))).toEqual([]);
    }),
  );

  it.effect('sends no write when only the last planned target drifted', () =>
    Effect.gen(function* () {
      const { runGit, head, fix } = makeHistory();
      const details = { headRefOid: head };
      const plan = { push: fix, replies: [reply], resolves: ['thread-2'] };

      const lastThread = reviewThread(
        'thread-2',
        page([reviewComment('comment-2', account('octocat'))]),
      );

      const before = { details, threads: [thread, lastThread] };
      const { planPath, digest: previewed } = writePlan(plan, before);
      const gitWrites: string[][] = [];
      const ghCalls: string[][] = [];

      const readGit = recordGitWrites(runGit, gitWrites);

      const runGh = makeFeedbackGh({ details, threads: [thread] }, ghCalls);
      const result = yield* runPublish([planPath, '--approved-sha256', previewed], runGh, readGit);

      expect(result).toEqual({
        exitCode: 1,
        stdout: 'Drift: the thread thread-2 is gone\nResult: drift\n',
        stderr: 'fyr: pr feedback publish wrote nothing\n',
      });

      expect(gitWrites).toEqual([]);
      expect(ghCalls.filter((call) => !isReadCall(call))).toEqual([]);
    }),
  );

  it.effect('reports head drift and exits 1 when a push names a missing commit', () =>
    Effect.gen(function* () {
      const { repository, runGit, head, rebasedHead } = makeHistory();

      const { planPath, digest: previewed } = writePlan(
        { push: 'a'.repeat(40) },
        { details: { headRefOid: head } },
      );

      const calls: string[][] = [];
      const runGh = makeFeedbackGh({ details: { headRefOid: rebasedHead } }, calls);
      const result = yield* runPublish([planPath, '--sha256', previewed], runGh, runGit);

      expect(result).toEqual({
        exitCode: 1,
        stdout: `Drift: the head is ${rebasedHead}, and the document has ${head}\nResult: drift\n`,
        stderr: 'fyr: pr feedback publish wrote nothing\n',
      });

      expect(calls.filter((call) => !isReadCall(call))).toEqual([]);
      expect(readdirSync(join(repository.folder, '.git/fyr/pr-feedback'))).toEqual([]);
    }),
  );

  it.effect('sends each write, prints its outcome and exits 0 when every write is in place', () =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();
      const plan = { body: 'New body.', replies: [reply], resolves: ['thread-1'] };
      const { planPath, digest: previewed } = writePlan(plan, gitHub);
      const fake = makeGitHubFake(gitHub, runGit);

      expect(
        yield* runPublish([planPath, '--approved-sha256', previewed], fake.runGh, fake.runGit),
      ).toEqual({
        exitCode: 0,
        stdout: [
          'Body: landed',
          'Reply: landed thread-1 src/cli.ts:12',
          'Resolve: landed thread-1 src/cli.ts:12',
          'Result: done',
          '',
        ].join('\n'),
        stderr: '',
      });
    }),
  );

  it.effect('exits 2 when another process publishes on the pull request', () =>
    Effect.gen(function* () {
      const { repository, runGit } = makeHistory();
      const { planPath, digest: previewed } = writePlan({ replies: [reply] }, gitHub);
      const lockFolder = join(repository.folder, '.git/fyr/pr-feedback');

      mkdirSync(lockFolder, { recursive: true });
      writeFileSync(join(lockFolder, `${pullRequestId}.lock`), '1');

      expect(
        yield* runPublish([planPath, '--approved-sha256', previewed], refuseGh, runGit),
      ).toEqual({
        exitCode: 2,
        stdout: 'Result: could-not-run\n',
        stderr: `fyr: pr feedback publish stopped: process 1 already publishes feedback on ${pullRequestUrl}\n`,
      });
    }),
  );

  it.effect('exits 2 with the failed release of the lock after it sent each write', () =>
    Effect.gen(function* () {
      const { repository, runGit } = makeHistory();
      const plan = { body: 'New body.' };
      const { planPath, digest: previewed } = writePlan(plan, gitHub);
      const fake = makeGitHubFake(gitHub, runGit);
      const lockFile = join(repository.folder, '.git/fyr/pr-feedback', `${pullRequestId}.lock`);

      const unreleasable = failLockRemoval(`EACCES: permission denied, unlink '${lockFile}'`);

      const result = yield* runPublish(
        [planPath, '--sha256', previewed],
        fake.runGh,
        fake.runGit,
        unreleasable,
      );

      expect(result).toEqual({
        exitCode: 2,
        stdout: 'Body: landed\nResult: could-not-run\n',
        stderr: `fyr: pr feedback publish stopped: EACCES: permission denied, unlink '${lockFile}'\n`,
      });

      expect(fake.applied).toEqual([`body ${pullRequestId} New body.`]);
    }),
  );

  it.effect(
    'prints the drift and exits 2 when the lock is not given back after a preflight stop',
    () =>
      Effect.gen(function* () {
        const { repository, runGit } = makeHistory();
        const { planPath, digest: previewed } = writePlan({ replies: [reply] }, gitHub);
        const lockFile = join(repository.folder, '.git/fyr/pr-feedback', `${pullRequestId}.lock`);

        const result = yield* runPublish(
          [planPath, '--approved-sha256', previewed],
          makeFeedbackGh({ threads: [] }),
          runGit,
          failLockRemoval(`EACCES: permission denied, unlink '${lockFile}'`),
        );

        expect(result).toEqual({
          exitCode: 2,
          stdout: 'Drift: the thread thread-1 is gone\nResult: could-not-run\n',
          stderr: `fyr: pr feedback publish stopped: EACCES: permission denied, unlink '${lockFile}'\n`,
        });
      }),
  );

  it.effect('exits 5 with the unknown write when stderr cannot be written', () =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();
      const { planPath, digest: previewed } = writePlan({ replies: [reply] }, gitHub);
      const fake = makeGitHubFake(gitHub, runGit);

      fake.failure = { at: 0, kind: 'lost' };

      const result = yield* publishWithFullStderr(
        [planPath, '--approved-sha256', previewed],
        fake.runGh,
        fake.runGit,
      );

      expect(result.exitCode).toBe(5);
      expect(result.stdout).toMatch(/^Reply: unknown thread-1 .*\nStopped: .*\nResult: unknown$/u);
    }),
  );

  it.effect('exits 2 with its tag on a bad argument when stderr cannot be written', () =>
    Effect.gen(function* () {
      const result = yield* publishWithFullStderr(['plan.json', '--sha256'], refuseGh, refuseGit);

      expect(result).toEqual({ exitCode: 2, stdout: 'Result: could-not-run' });
    }),
  );

  it.effect('exits 1 with the drift when stderr cannot be written', () =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();
      const { planPath, digest: previewed } = writePlan({ replies: [reply] }, gitHub);

      const result = yield* publishWithFullStderr(
        [planPath, '--approved-sha256', previewed],
        makeFeedbackGh({ threads: [] }),
        runGit,
      );

      expect(result).toEqual({
        exitCode: 1,
        stdout: 'Drift: the thread thread-1 is gone\nResult: drift',
      });
    }),
  );

  it.effect('exits 2 with its tag on a held lock when stderr cannot be written', () =>
    Effect.gen(function* () {
      const { repository, runGit } = makeHistory();
      const { planPath, digest: previewed } = writePlan({ replies: [reply] }, gitHub);
      const lockFolder = join(repository.folder, '.git/fyr/pr-feedback');

      mkdirSync(lockFolder, { recursive: true });
      writeFileSync(join(lockFolder, `${pullRequestId}.lock`), '1');

      const result = yield* publishWithFullStderr(
        [planPath, '--sha256', previewed],
        refuseGh,
        runGit,
      );

      expect(result).toEqual({ exitCode: 2, stdout: 'Result: could-not-run' });
    }),
  );

  it.effect('exits 5 when the lock stays and stderr cannot be written', () =>
    Effect.gen(function* () {
      const { repository, runGit } = makeHistory();
      const { planPath, digest: previewed } = writePlan({ replies: [reply] }, gitHub);
      const fake = makeGitHubFake(gitHub, runGit);
      const lockFile = join(repository.folder, '.git/fyr/pr-feedback', `${pullRequestId}.lock`);

      fake.failure = { at: 0, kind: 'lost' };

      const result = yield* publishWithFullStderr(
        [planPath, '--approved-sha256', previewed],
        fake.runGh,
        fake.runGit,
        failLockRemoval(`EACCES: permission denied, unlink '${lockFile}'`),
      );

      expect(result.exitCode).toBe(5);
      expect(result.stdout).toMatch(/^Reply: unknown thread-1 .*\nStopped: .*\nResult: unknown$/u);
    }),
  );

  it.effect('exits 5 with the unknown write when the lock is not given back after it', () =>
    Effect.gen(function* () {
      const { repository, runGit } = makeHistory();
      const { planPath, digest: previewed } = writePlan({ replies: [reply] }, gitHub);
      const fake = makeGitHubFake(gitHub, runGit);
      const lockFile = join(repository.folder, '.git/fyr/pr-feedback', `${pullRequestId}.lock`);

      fake.failure = { at: 0, kind: 'lost' };

      const result = yield* runPublish(
        [planPath, '--approved-sha256', previewed],
        fake.runGh,
        fake.runGit,
        failLockRemoval(`EACCES: permission denied, unlink '${lockFile}'`),
      );

      expect(result.exitCode).toBe(5);

      expect(result.stdout).toMatch(
        /^Reply: unknown thread-1 .*\nStopped: .*\nResult: unknown\n$/u,
      );

      expect(result.stderr).toContain(`unlink '${lockFile}'`);
    }),
  );

  it.effect(
    'exits 2 with the message of the system and sends nothing when the lock cannot be made',
    () =>
      Effect.gen(function* () {
        const { runGit } = makeHistory();
        const { planPath, digest: previewed } = writePlan({ body: 'New body.' }, gitHub);
        const fake = makeGitHubFake(gitHub, runGit);

        const result = yield* runPublish(
          [planPath, '--sha256', previewed],
          fake.runGh,
          fake.runGit,
          unlinkable,
        );

        expect(result).toEqual({
          exitCode: 2,
          stdout: 'Result: could-not-run\n',
          stderr: 'fyr: pr feedback publish stopped: EACCES: permission denied\n',
        });

        expect(fake.writeCalls).toBe(0);
      }),
  );

  it.effect('prints what landed and why it stopped, and exits 1 when a call fails', () =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();
      const plan = { body: 'New body.', resolves: ['thread-1'] };
      const { planPath, digest: previewed } = writePlan(plan, gitHub);
      const fake = makeGitHubFake(gitHub, runGit);

      fake.failure = { at: 1, kind: 'refused' };

      expect(yield* runPublish([planPath, '--sha256', previewed], fake.runGh, fake.runGit)).toEqual(
        {
          exitCode: 1,
          stdout: [
            'Body: landed',
            'Resolve: not sent thread-1 src/cli.ts:12',
            "Stopped: gh: Could not resolve to a node with the global id of 'thread-0'",
            'Result: failed-call',
            '',
          ].join('\n'),
          stderr: 'fyr: pr feedback publish stopped before it sent every write\n',
        },
      );
    }),
  );

  it.effect('prints what landed and why it stopped, and exits 5 when a write is unknown', () =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();
      const plan = { body: 'New body.', replies: [reply], resolves: ['thread-1'] };
      const { planPath, digest: previewed } = writePlan(plan, gitHub);
      const fake = makeGitHubFake(gitHub, runGit);

      fake.failure = { at: 1, kind: 'refused' };

      expect(
        yield* runPublish([planPath, '--approved-sha256', previewed], fake.runGh, fake.runGit),
      ).toEqual({
        exitCode: 5,
        stdout: [
          'Body: landed',
          'Reply: unknown thread-1 src/cli.ts:12',
          'Resolve: not sent thread-1 src/cli.ts:12',
          "Stopped: gh: Could not resolve to a node with the global id of 'thread-0'",
          'Result: unknown',
          '',
        ].join('\n'),
        stderr: 'fyr: pr feedback publish stopped before it sent every write\n',
      });
    }),
  );
});

describe('fyr pr feedback publish --approved-sha256', () => {
  it.effect('sends the exact approved drafts to their targets before resolving the thread', () =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();
      const replyBody = 'Fixed the first point.\n\nSee `index.ts`.';
      const summaryComment = 'The second point needs a separate fix.\n';

      const plan = {
        replies: [{ ...reply, body: replyBody }],
        summaryComment,
        resolves: [reply.threadId],
      };

      const { planPath, digest: previewed } = writePlan(plan, gitHub);
      const fake = makeGitHubFake(gitHub, runGit);

      const preview = yield* runPublish([planPath, '--dry-run'], fake.runGh, fake.runGit);
      expect(preview.stdout).toContain(`Digest: ${previewed}\nResult: previewed\n`);

      const result = yield* runPublish(
        [planPath, '--approved-sha256', previewed],
        fake.runGh,
        fake.runGit,
      );

      expect(result.exitCode).toBe(0);

      expect(fake.applied).toEqual([
        `reply ${reply.threadId} ${replyBody}`,
        `summaryComment ${pullRequestId} ${summaryComment}`,
        `resolve ${reply.threadId}`,
      ]);
    }),
  );

  it.effect.each([
    ['reply text', { replies: [{ ...reply, body: 'Edited draft.' }] }],
    ['thread destination', { replies: [{ ...reply, threadId: 'thread-2' }] }],
    ['paired resolution', { resolves: [] }],
  ] as const)('rejects a change to the %s under the old approval', ([_name, changes]) =>
    Effect.gen(function* () {
      const { runGit } = makeHistory();

      const { planPath, digest: previewed } = writePlan(
        { replies: [reply], resolves: [reply.threadId] },
        gitHub,
      );

      const plan = JSON.parse(readFileSync(planPath, 'utf8')) as Record<string, unknown>;
      writeFileSync(planPath, JSON.stringify({ ...plan, ...changes }));
      const fake = makeGitHubFake(gitHub, runGit);

      const result = yield* runPublish(
        [planPath, '--approved-sha256', previewed],
        fake.runGh,
        fake.runGit,
      );

      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain('preview the plan again');
      expect(fake.writeCalls).toBe(0);
    }),
  );
});

describe('fyr pr feedback publish, with arguments it cannot use', () => {
  it.effect.each([
    [[], 'pr feedback publish needs a plan file'],
    [['--dry-run'], 'pr feedback publish needs a plan file'],
    [
      ['plan.json'],
      'pr feedback publish needs one of --dry-run, --sha256 <digest> or --approved-sha256 <digest>',
    ],
    [
      ['plan.json', 'other.json', '--dry-run'],
      "unexpected argument 'other.json' for pr feedback publish",
    ],
    [['plan.json', '--json'], "unknown option '--json' for pr feedback publish"],
    [['plan.json', '--sha256'], '--sha256 needs the digest that --dry-run printed'],
    [
      ['plan.json', '--approved-sha256'],
      '--approved-sha256 needs the digest of the plan whose drafts the owner accepted',
    ],
    [['--sha256', '--dry-run', 'plan.json'], '--sha256 needs the digest that --dry-run printed'],
    [
      ['plan.json', '--sha256', digest, '--dry-run'],
      'pr feedback publish takes only one of --dry-run, --sha256 <digest> or --approved-sha256 <digest>',
    ],
    [
      ['plan.json', '--sha256', digest, '--approved-sha256', digest],
      'pr feedback publish takes only one of --dry-run, --sha256 <digest> or --approved-sha256 <digest>',
    ],
    [['plan.json', '--sha256', digest, '--sha256', digest], '--sha256 was given twice'],
    [
      ['plan.json', '--sha256', 'D'.repeat(64)],
      `'${'D'.repeat(64)}' is not a SHA-256 digest of 64 lowercase hex digits`,
    ],
    [
      ['plan.json', '--sha256', 'https://alice:secret@example.test/'],
      "'https://example.test/' is not a SHA-256 digest of 64 lowercase hex digits",
    ],
  ] as const)('rejects %j without reading a file or running gh', ([publishArguments, problem]) =>
    Effect.gen(function* () {
      expect(yield* runPublish([...publishArguments])).toEqual({
        exitCode: 2,
        stdout: 'Result: could-not-run\n',
        stderr: `fyr: ${problem}\n${usage}`,
      });
    }),
  );

  it.effect('takes a plan file whose name is the digest that follows --sha256', () =>
    Effect.gen(function* () {
      const result = yield* runPublish([digest, '--sha256', digest]);

      expect(result.stderr).toMatch(
        new RegExp(`^fyr: pr feedback publish stopped: ENOENT: .*'${digest}'\\n$`, 'u'),
      );
    }),
  );
});
