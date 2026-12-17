import { createHash } from 'node:crypto';
import { join } from 'node:path';

import { it } from '@effect/vitest';
import { Effect, FileSystem } from 'effect';
import { TestClock } from 'effect/testing';
import { describe, expect } from 'vitest';

import { withGh } from '../../../../tests/ghService.ts';
import {
  baseHead,
  makePullRequestResponse,
  pullRequestId,
  pullRequestUrl,
} from '../../../../tests/pullRequestResponse.ts';
import {
  commitAt,
  findReviewFolder,
  inReviewRepository,
  linearHistory,
  writeReport,
  makeFinding,
} from '../../../../tests/reviewRepository.ts';
import { Git, GitCommandError } from '../../git.ts';
import { GhCommandError } from '../gh/gh.ts';
import { mergePullRequest } from './merge.ts';

type JsonRecord = Record<string, unknown>;

// What GitHub, the clone and git hold. By default every check of `fyr pr merge` passes.
interface World {
  status: JsonRecord;
  details: JsonRecord;
  allowed: { merge: boolean; squash: boolean; rebase: boolean };
  configured: string | undefined;
  grant: JsonRecord | undefined;
  round: JsonRecord | undefined;
  merge: () => string;
  disarm: () => string;
  merged: () => JsonRecord;
  // What a read finds once auto-merge was disabled. By default the same as before.
  afterDisarm: (() => JsonRecord) | undefined;
  comparisonError: string | undefined;
  // Runs on each git call that looks a commit up, which the check of the review records makes.
  duringReads: Effect.Effect<void>;
}

const mergeBase = commitAt(1);

const head = commitAt(5);

const mergeCommit = 'c'.repeat(40);

const branch = 'feat/merge';

const token = 'ab'.repeat(16);

const grant = {
  kind: 'full-send',
  branch,
  repository: 'sQVe/fyr',
  task: 'merge the change',
  words: 'full send',
  source: 'owner',
  startedAt: new Date(0).toISOString(),
  token,
};

const round = {
  version: 2,
  report: `${mergeBase}..${head}.md`,
  base: mergeBase,
  head,
  from: mergeBase,
  previous: null,
  status: 'complete',
  clean: true,
  independent: true,
  findings: [],
  verdicts: {},
};

const mergedPullRequest = {
  state: 'MERGED',
  headRefOid: head,
  isInMergeQueue: false,
  autoMergeRequest: null,
  mergeCommit: { oid: mergeCommit },
};

const passingWorld: World = {
  status: {},
  details: {},
  allowed: { merge: false, squash: true, rebase: false },
  configured: undefined,
  grant,
  round,
  merge: () => '',
  disarm: () => '',
  merged: () => mergedPullRequest,
  afterDisarm: undefined,
  comparisonError: undefined,
  duringReads: Effect.void,
};

const answerDetails = (changes: JsonRecord): string =>
  JSON.stringify({
    data: {
      viewer: { login: 'sQVe' },
      repository: {
        owner: { login: 'sQVe' },
        name: 'fyr',
        pullRequest: {
          number: 30,
          id: pullRequestId,
          url: pullRequestUrl,
          state: 'OPEN',
          isDraft: false,
          author: { login: 'sQVe' },
          baseRefName: 'main',
          baseRef: { target: { oid: baseHead } },
          headRefName: branch,
          headRefOid: head,
          headRepository: { url: 'https://github.com/sQVe/fyr' },
          isCrossRepository: false,
          mergeable: 'MERGEABLE',
          body: '**The change.**',
          ...changes,
        },
      },
    },
  });

const answerRepository = (repository: JsonRecord): string =>
  JSON.stringify({ data: { repository } });

// Answers each read of the command by what its query asks for.
const answerGh = (world: World, ghArguments: string[], isDisarmed: boolean): string => {
  const call = ghArguments.join(' ');

  if (call.startsWith('pr merge ')) {
    return call.endsWith(' --disable-auto') ? world.disarm() : world.merge();
  }

  if (call.endsWith(`/compare/main...${head}?per_page=1`)) {
    return JSON.stringify({ merge_base_commit: { sha: mergeBase } });
  }

  if (call.includes('statusCheckRollup')) {
    return makePullRequestResponse({ headRefOid: head, ...world.status });
  }

  if (call.includes('headRepository {')) {
    return answerDetails(world.details);
  }

  if (call.includes('nameWithOwner')) {
    return answerRepository({ nameWithOwner: 'sQVe/fyr', defaultBranchRef: { name: 'main' } });
  }

  if (call.includes('squashMergeAllowed')) {
    return answerRepository({
      mergeCommitAllowed: world.allowed.merge,
      squashMergeAllowed: world.allowed.squash,
      rebaseMergeAllowed: world.allowed.rebase,
    });
  }

  if (call.includes('isInMergeQueue')) {
    const read = isDisarmed ? (world.afterDisarm ?? world.merged) : world.merged;

    return answerRepository({ pullRequest: read() });
  }

  throw new Error(`unexpected gh call: gh ${call}`);
};

const writeClone = Effect.fn('writeClone')(function* (commonFolder: string, world: World) {
  const fileSystem = yield* FileSystem.FileSystem;

  if (world.grant !== undefined) {
    const grants = join(commonFolder, 'fyr', 'grants');
    const name = createHash('sha256').update(branch).digest('hex');

    yield* fileSystem.makeDirectory(grants, { recursive: true });
    yield* fileSystem.writeFileString(join(grants, `${name}.json`), JSON.stringify(world.grant));
  }

  if (world.round !== undefined) {
    const report = String(world.round['report']);
    const record = join(findReviewFolder(commonFolder), report.replace(/\.md$/u, '.json'));

    yield* writeReport(commonFolder, report);
    yield* fileSystem.writeFileString(record, JSON.stringify(world.round));
  }
});

const noValue = new GitCommandError({ message: '', exitStatus: 1, isToolMissing: false });

const failComparison = (message: string) =>
  Effect.fail(new GitCommandError({ message, exitStatus: 128, isToolMissing: false }));

const listMergeCalls = (ghCalls: string[][]): string[][] =>
  ghCalls.filter(([command, action]) => command === 'pr' && action === 'merge');

const disableCall = ['pr', 'merge', '30', '--repo', 'sQVe/fyr', '--disable-auto'];

const runMerge = (changes: Partial<World> = {}) => {
  const world = { ...passingWorld, ...changes };
  const ghCalls: string[][] = [];

  const runGh = (ghArguments: string[]): string => {
    const isDisarmed = ghCalls.some((call) => call.includes('--disable-auto'));

    ghCalls.push(ghArguments);

    return answerGh(world, ghArguments, isDisarmed);
  };

  const merge = mergePullRequest({ number: 30, token }).pipe(
    // A failure of the merge is a result here, so a test can still read the calls to gh.
    Effect.catch((error) => Effect.succeed(error)),
    withGh(runGh),
    Effect.updateService(Git, (git) => ({
      run: (gitArguments, environment) => {
        // The fake history has no replacement, so the option that turns them off changes nothing.
        const call = gitArguments.filter((argument) => argument !== '--no-replace-objects');

        // Only the comparison of a rebase lists commits.
        if (call[0] === 'rev-list' && world.comparisonError !== undefined) {
          return failComparison(world.comparisonError);
        }

        if (call.includes('--verify')) {
          return Effect.andThen(world.duringReads, git.run(call, environment));
        }

        if (call.join(' ') !== 'config --get fyr.merge.method') {
          return git.run(call, environment);
        }

        return world.configured === undefined
          ? Effect.fail(noValue)
          : Effect.succeed(`${world.configured}\n`);
      },
    })),
  );

  return inReviewRepository(linearHistory, (commonFolder) =>
    writeClone(commonFolder, world).pipe(
      Effect.andThen(merge),
      Effect.map((result) => ({
        result,
        ghCalls,
        ghWrites: listMergeCalls(ghCalls),
        mergeCalls: listMergeCalls(ghCalls).filter((call) => !call.includes('--disable-auto')),
        disarmCalls: listMergeCalls(ghCalls).filter((call) => call.includes('--disable-auto')),
      })),
    ),
  );
};

const refused = (message: string, tag: string) => ({ outcome: 'refused', tag, message });

// In the order that the command checks them. Each entry breaks its own check.
const checks: readonly { tag: string; changes: Partial<World> }[] = [
  { tag: 'not-ready', changes: { status: { mergeStateStatus: 'BLOCKED' } } },
  { tag: 'no-grant', changes: { grant: undefined } },
  { tag: 'stacked', changes: { details: { baseRefName: 'parent' } } },
  { tag: 'merge-method', changes: { allowed: { merge: true, squash: true, rebase: false } } },
  { tag: 'unreviewed-head', changes: { round: undefined } },
];

// Breaks the check at `index` and every check after it.
const breakFrom = (index: number): Partial<World> => {
  const broken = checks.slice(index).map((check) => check.changes);
  const detailChanges = broken.map((changes) => changes.details);
  const details: unknown = Object.assign({}, ...detailChanges);

  return Object.assign({}, ...broken, { details }) as Partial<World>;
};

describe('the refusals of mergePullRequest', () => {
  it.effect.each(checks.map(({ tag }, index) => ({ tag, index })))(
    'refuses as $tag, before every later check, and merges nothing',
    ({ tag, index }) =>
      Effect.gen(function* () {
        const { result, ghWrites } = yield* runMerge(breakFrom(index));

        expect(result).toMatchObject({ outcome: 'refused', tag });
        expect(ghWrites).toEqual([]);
      }),
  );

  const followUp = { verdict: 'follow-up', ticket: 'CAT-8' };

  it.effect.each([
    {
      shape: 'one low follow-up and one fixed finding',
      verdicts: { '1': followUp, '2': { verdict: 'fixed', commit: head } },
    },
    {
      shape: 'only low follow-up findings',
      verdicts: { '1': followUp, '2': followUp },
    },
  ])('merges a PR that lists unverified items and has $shape', ({ verdicts }) =>
    Effect.gen(function* () {
      const body = 'Fixes CAT-7\n\n**Not verified:** search on Windows.';

      const { result } = yield* runMerge({
        details: { body },
        round: { ...round, findings: [makeFinding('1'), makeFinding('2')], verdicts },
      });

      expect(result).toEqual({ outcome: 'merged', commit: mergeCommit });
    }),
  );

  it.effect('refuses an added blocked finding beside a fixed one as blocked-finding', () =>
    Effect.gen(function* () {
      const verdicts = { '1': { verdict: 'fixed', commit: head }, '2': { verdict: 'blocked' } };

      const { result, ghWrites } = yield* runMerge({
        round: { ...round, findings: [makeFinding('1'), makeFinding('2')], verdicts },
      });

      expect(result).toEqual(refused('finding "2" is blocked', 'blocked-finding'));
      expect(ghWrites).toEqual([]);
    }),
  );

  it.effect('names why the head is not ready', () =>
    Effect.gen(function* () {
      const { result } = yield* runMerge({
        status: { isDraft: true, mergeStateStatus: 'BLOCKED' },
      });

      const blockers = 'draft; merge state is BLOCKED';

      expect(result).toEqual(
        refused(`fyr pr status does not call ${head} ready: ${blockers}`, 'not-ready'),
      );
    }),
  );

  it.effect.each([
    {
      fork: { url: 'https://github.com/other/fyr' },
      named: 'the fork https://github.com/other/fyr',
    },
    { fork: null, named: 'a deleted fork' },
  ])('refuses the head of $named even with a grant for its branch name', ({ fork, named }) =>
    Effect.gen(function* () {
      const { result, ghWrites } = yield* runMerge({
        details: { isCrossRepository: true, headRepository: fork },
      });

      const reason = `the head of the pull request is in ${named}, and a grant covers a branch of sQVe/fyr`;

      expect(result).toEqual(refused(reason, 'no-grant'));
      expect(ghWrites).toEqual([]);
    }),
  );

  it.effect.each([
    {
      case: 'another token',
      changes: { grant: { ...grant, token: 'cd'.repeat(16) } },
      reason: `the token does not match the grant of ${branch}`,
    },
    {
      case: 'a full-stop grant',
      changes: { grant: { ...grant, kind: 'full-stop' } },
      reason: `the grant of ${branch} is full-stop, and this write needs full-send`,
    },
    {
      case: 'a grant for another repository',
      changes: { grant: { ...grant, repository: 'sQVe/other' } },
      reason: `the grant of ${branch} is for sQVe/other, not sQVe/fyr`,
    },
  ])('refuses $case as no-grant', ({ changes, reason }) =>
    Effect.gen(function* () {
      const { result, ghWrites } = yield* runMerge(changes);

      expect(result).toEqual(refused(reason, 'no-grant'));
      expect(ghWrites).toEqual([]);
    }),
  );

  it.effect('refuses as no-grant when the grant expires while the merge check reads', () =>
    Effect.gen(function* () {
      const { result, ghWrites } = yield* runMerge({
        duringReads: TestClock.adjust('90 minutes'),
      });

      expect(result).toMatchObject({ outcome: 'refused', tag: 'no-grant' });
      expect(ghWrites).toEqual([]);
    }),
  );

  it.effect.each([
    {
      tag: 'not-ready',
      change: (status: JsonRecord) => {
        status['mergeStateStatus'] = 'BLOCKED';
      },
      details: () => undefined,
    },
    {
      tag: 'stacked',
      change: () => undefined,
      details: (details: JsonRecord) => {
        details['baseRefName'] = 'parent';
      },
    },
  ])('refuses as $tag when the pull request changes while the merge check reads', (late) =>
    Effect.gen(function* () {
      const status: JsonRecord = {};
      const details: JsonRecord = {};

      const duringReads = Effect.sync(() => {
        late.change(status);
        late.details(details);
      });

      const { result, ghWrites } = yield* runMerge({ status, details, duringReads });

      expect(result).toMatchObject({ outcome: 'refused', tag: late.tag });
      expect(ghWrites).toEqual([]);
    }),
  );

  it.effect('reports head-changed when the head moves while the merge check reads', () =>
    Effect.gen(function* () {
      const status: JsonRecord = {};
      const details: JsonRecord = {};

      const duringReads = Effect.sync(() => {
        status['headRefOid'] = commitAt(4);
        details['headRefOid'] = commitAt(4);
      });

      const { result, ghWrites } = yield* runMerge({ status, details, duringReads });

      expect(result).toEqual({ outcome: 'head-changed' });
      expect(ghWrites).toEqual([]);
    }),
  );

  const unnamed =
    'sQVe/fyr allows merge, squash; name one of them with `git config fyr.merge.method`';

  it.effect.each([
    {
      case: 'no method is allowed',
      merge: false,
      configured: undefined,
      reason: 'sQVe/fyr allows no merge method',
    },
    { case: 'git config names no method', merge: true, configured: undefined, reason: unnamed },
    {
      case: 'git config names a method that is not allowed',
      merge: true,
      configured: 'rebase',
      reason: unnamed,
    },
    {
      case: 'git config names no merge method',
      merge: true,
      configured: 'fast-forward',
      reason: unnamed,
    },
  ])('refuses as merge-method when $case', ({ merge, configured, reason }) =>
    Effect.gen(function* () {
      const { result, ghWrites } = yield* runMerge({
        allowed: { merge, squash: merge, rebase: false },
        configured,
      });

      expect(result).toEqual(refused(reason, 'merge-method'));
      expect(ghWrites).toEqual([]);
    }),
  );

  it.effect('refuses a record that lost independence as unreviewed-head, and merges nothing', () =>
    Effect.gen(function* () {
      const { result, ghWrites } = yield* runMerge({ round: { ...round, independent: false } });
      const reason = `no clean, complete, independent review record covers ${mergeBase}..${head}`;

      expect(result).toEqual(refused(reason, 'unreviewed-head'));
      expect(ghWrites).toEqual([]);
    }),
  );

  it.effect.each([
    { tag: 'untriaged-finding', verdicts: {} },
    { tag: 'blocked-finding', verdicts: { '1': { verdict: 'blocked' } } },
  ])('refuses as $tag from the review records', ({ tag, verdicts }) =>
    Effect.gen(function* () {
      const { result, ghWrites } = yield* runMerge({
        round: { ...round, findings: [makeFinding('1')], verdicts },
      });

      expect(result).toMatchObject({ outcome: 'refused', tag });
      expect(ghWrites).toEqual([]);
    }),
  );
});

const namesRepository = (call: string[]): boolean => {
  const byFields = call.includes('owner=sQVe') && call.includes('name=fyr');
  const byOption = call.includes('sQVe/fyr');
  const byPath = call.some((argument) => argument.startsWith('repos/sQVe/fyr/'));

  return byFields || byOption || byPath;
};

const failGh = (message: string) => (): never => {
  throw new GhCommandError({ message, exitStatus: 1 });
};

describe('the merge of mergePullRequest', () => {
  it.effect.each([
    { method: 'merge', allowed: { merge: true, squash: false, rebase: false } },
    { method: 'squash', allowed: { merge: false, squash: true, rebase: false } },
    { method: 'rebase', allowed: { merge: false, squash: false, rebase: true } },
  ])('merges the head with $method, the one allowed method', ({ method, allowed }) =>
    Effect.gen(function* () {
      const { result, mergeCalls } = yield* runMerge({ allowed });

      expect(result).toEqual({ outcome: 'merged', commit: mergeCommit });

      expect(mergeCalls).toEqual([
        ['pr', 'merge', '30', '--repo', 'sQVe/fyr', '--match-head-commit', head, `--${method}`],
      ]);
    }),
  );

  it.effect('merges with the method that git config names among several allowed ones', () =>
    Effect.gen(function* () {
      const { mergeCalls } = yield* runMerge({
        allowed: { merge: true, squash: true, rebase: true },
        configured: 'rebase',
      });

      expect(mergeCalls).toEqual([
        ['pr', 'merge', '30', '--repo', 'sQVe/fyr', '--match-head-commit', head, '--rebase'],
      ]);
    }),
  );

  it.effect('names the repository it read first in every later call to gh', () =>
    Effect.gen(function* () {
      const { result, ghCalls, mergeCalls } = yield* runMerge();
      const [first, ...later] = ghCalls;
      const unbound = later.filter((call) => !namesRepository(call));
      const named = ['-f', 'owner=sQVe', '-f', 'name=fyr'];
      const findCall = (text: string) => ghCalls.find((call) => call.join(' ').includes(text));

      const methodsRead = findCall('squashMergeAllowed');
      const stateRead = findCall('isInMergeQueue');
      const compareRead = findCall('/compare/');

      expect(result).toEqual({ outcome: 'merged', commit: mergeCommit });
      expect(first).toContain('owner={owner}');
      expect(later).toHaveLength(8);
      expect(unbound).toEqual([]);
      expect(compareRead).toEqual(['api', `repos/sQVe/fyr/compare/main...${head}?per_page=1`]);

      expect(methodsRead).toEqual([
        'api',
        'graphql',
        ...named,
        '-f',
        expect.stringContaining('squashMergeAllowed'),
      ]);

      expect(stateRead?.slice(2, 6)).toEqual(named);

      expect(mergeCalls).toEqual([
        ['pr', 'merge', '30', '--repo', 'sQVe/fyr', '--match-head-commit', head, '--squash'],
      ]);
    }),
  );

  it.effect('reads the merged pull request back by its number', () =>
    Effect.gen(function* () {
      const { ghCalls } = yield* runMerge();

      expect(ghCalls.at(-1)).toEqual([
        'api',
        'graphql',
        '-f',
        'owner=sQVe',
        '-f',
        'name=fyr',
        '-F',
        'number=30',
        '-f',
        expect.stringContaining('isInMergeQueue'),
      ]);
    }),
  );

  it.effect('reports a pull request that joined a merge queue', () =>
    Effect.gen(function* () {
      const { result, disarmCalls } = yield* runMerge({
        merged: () => ({
          ...mergedPullRequest,
          state: 'OPEN',
          isInMergeQueue: true,
          mergeCommit: null,
        }),
      });

      expect(result).toEqual({ outcome: 'merge-queued' });
      expect(disarmCalls).toEqual([]);
    }),
  );

  it.effect('reports a head that GitHub says changed', () =>
    Effect.gen(function* () {
      const { result } = yield* runMerge({
        merge: () => {
          throw new GhCommandError({
            message:
              'GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)',
            exitStatus: 1,
          });
        },
      });

      expect(result).toEqual({ outcome: 'head-changed' });
    }),
  );

  const openPullRequest = { ...mergedPullRequest, state: 'OPEN', mergeCommit: null };

  it.effect.each([
    {
      case: 'gh fails and the pull request stays open',
      changes: { merge: failGh('HTTP 502'), merged: () => openPullRequest },
      reason: 'HTTP 502',
      disarmed: true,
    },
    {
      case: 'gh succeeds and the pull request stays open',
      changes: { merged: () => openPullRequest },
      reason: 'the pull request is open and in no merge queue',
      disarmed: true,
    },
    {
      case: 'the read after the merge fails',
      changes: { merged: failGh('the read failed'), afterDisarm: () => openPullRequest },
      reason: 'the read failed',
      disarmed: true,
    },
    {
      case: 'GitHub names no merge commit',
      changes: { merged: () => ({ ...mergedPullRequest, mergeCommit: null }) },
      reason: 'GitHub names no merge commit',
      disarmed: false,
    },
    {
      case: 'the pull request merged at another head',
      changes: { merged: () => ({ ...mergedPullRequest, headRefOid: commitAt(4) }) },
      reason: `the pull request is merged at ${commitAt(4)}, not at ${head}`,
      disarmed: false,
    },
    {
      case: 'the pull request is queued at another head',
      changes: {
        merged: () => ({ ...openPullRequest, isInMergeQueue: true, headRefOid: commitAt(4) }),
        afterDisarm: () => openPullRequest,
      },
      reason: `the pull request is queued at ${commitAt(4)}, not at ${head}`,
      disarmed: true,
    },
    {
      case: 'the merge call hits a bug',
      changes: {
        merge: (): never => {
          throw new Error('a bug');
        },
      },
      reason: 'a bug',
      disarmed: true,
    },
  ])('reports an unknown outcome when $case', ({ changes, reason, disarmed }) =>
    Effect.gen(function* () {
      const { result, disarmCalls } = yield* runMerge(changes);
      const message = disarmed ? `${reason}; auto-merge is disabled` : reason;

      expect(result).toEqual({ outcome: 'unknown', message });
      const expectedDisarms = disarmed ? [disableCall] : [];

      expect(disarmCalls).toEqual(expectedDisarms);
    }),
  );

  it.effect('keeps the outcome unknown when gh cannot disable auto-merge', () =>
    Effect.gen(function* () {
      const { result } = yield* runMerge({
        merged: () => openPullRequest,
        disarm: failGh('the pull request has no auto-merge'),
      });

      expect(result).toEqual({
        outcome: 'unknown',
        message:
          'the pull request is open and in no merge queue; ' +
          'auto-merge may still be on: the pull request has no auto-merge',
      });
    }),
  );

  it.effect.each([
    {
      case: 'still in a merge queue',
      state: { ...openPullRequest, isInMergeQueue: true, headRefOid: commitAt(4) },
      reason: `the pull request is queued at ${commitAt(4)}, not at ${head}`,
      note: 'the pull request is still in a merge queue',
    },
    {
      case: 'still set to merge on its own',
      state: { ...openPullRequest, autoMergeRequest: { enabledAt: new Date(0).toISOString() } },
      reason: 'the pull request is open and in no merge queue',
      note: 'GitHub still shows auto-merge on',
    },
  ])('says auto-merge may still be on when the read after the disable shows it $case', (row) =>
    Effect.gen(function* () {
      const { result } = yield* runMerge({ merged: () => row.state });

      expect(result).toEqual({
        outcome: 'unknown',
        message: `${row.reason}; auto-merge may still be on: ${row.note}`,
      });
    }),
  );

  it.effect('says auto-merge may still be on when the read after the disable fails', () =>
    Effect.gen(function* () {
      const { result } = yield* runMerge({
        merged: () => openPullRequest,
        afterDisarm: failGh('the read failed'),
      });

      expect(result).toEqual({
        outcome: 'unknown',
        message:
          'the pull request is open and in no merge queue; auto-merge may still be on: the read failed',
      });
    }),
  );

  it.effect('keeps the outcome unknown when the disable of auto-merge hits a bug', () =>
    Effect.gen(function* () {
      const { result } = yield* runMerge({
        merged: () => openPullRequest,
        disarm: (): never => {
          throw new Error('a bug');
        },
      });

      expect(result).toEqual({
        outcome: 'unknown',
        message:
          'the pull request is open and in no merge queue; auto-merge may still be on: a bug',
      });
    }),
  );

  it.effect('reports the merge commit when gh fails after GitHub merged the head', () =>
    Effect.gen(function* () {
      const { result } = yield* runMerge({ merge: failGh('the connection closed') });

      expect(result).toEqual({ outcome: 'merged', commit: mergeCommit });
    }),
  );

  it.effect('fails and merges nothing when the comparison of a rebase fails', () =>
    Effect.gen(function* () {
      const { result, ghWrites } = yield* runMerge({
        round: { ...round, report: `${mergeBase}..${commitAt(3)}.md`, head: commitAt(3) },
        comparisonError: 'git is broken',
      });

      expect(result).toMatchObject({ _tag: 'GitCommandError', message: 'git is broken' });
      expect(ghWrites).toEqual([]);
    }),
  );
});
