import { createHash } from 'node:crypto';
import { join } from 'node:path';

import { it } from '@effect/vitest';
import { Effect, FileSystem } from 'effect';
import { describe, expect } from 'vitest';

import { runCliEffect, unusedPaths, usage } from '../../../tests/cliHarness.ts';
import {
  baseHead,
  makePullRequestResponse,
  pullRequestId,
  pullRequestUrl,
} from '../../../tests/pullRequestResponse.ts';
import {
  commitAt,
  findReviewFolder,
  inReviewRepository,
  linearHistory,
  writeReport,
} from '../../../tests/reviewRepository.ts';
import { Git, GitCommandError } from '../../core/git.ts';
import { GhCommandError } from '../../core/pr/gh/gh.ts';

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
  merged: () => JsonRecord;
  comparisonError: string | undefined;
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
  report: `${mergeBase}..${head}.md`,
  base: mergeBase,
  head,
  from: mergeBase,
  previous: null,
  status: 'complete',
  clean: true,
  findings: [],
  verdicts: {},
};

const mergedPullRequest = {
  state: 'MERGED',
  headRefOid: head,
  isInMergeQueue: false,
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
  merged: () => mergedPullRequest,
  comparisonError: undefined,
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
const answerGh = (world: World, ghArguments: string[]): string => {
  const call = ghArguments.join(' ');

  if (call.startsWith('pr merge ')) {
    return world.merge();
  }

  if (call === `api repos/sQVe/fyr/compare/${baseHead}...${head}?per_page=1`) {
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
    return answerRepository({ pullRequest: world.merged() });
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

const runMerge = (
  changes: Partial<World> = {},
  mergeArguments: string[] = ['30', '--token', token],
) => {
  const world = { ...passingWorld, ...changes };
  const ghCalls: string[][] = [];

  const runGh = (ghArguments: string[]): string => {
    ghCalls.push(ghArguments);

    return answerGh(world, ghArguments);
  };

  const runCommand = runCliEffect(['pr', 'merge', ...mergeArguments], unusedPaths, { runGh }).pipe(
    Effect.updateService(Git, (git) => ({
      run: (gitArguments, environment) => {
        // Only the comparison of a rebase reads with replacements off.
        const isComparison = gitArguments[0] === '--no-replace-objects';

        if (isComparison && world.comparisonError !== undefined) {
          return failComparison(world.comparisonError);
        }

        if (gitArguments.join(' ') !== 'config --get fyr.merge.method') {
          return git.run(gitArguments, environment);
        }

        return world.configured === undefined
          ? Effect.fail(noValue)
          : Effect.succeed(`${world.configured}\n`);
      },
    })),
  );

  return inReviewRepository(linearHistory, (commonFolder) =>
    writeClone(commonFolder, world).pipe(
      Effect.andThen(runCommand),
      Effect.map((result) => ({
        ...result,
        ghCalls,
        mergeCalls: ghCalls.filter(([command, action]) => command === 'pr' && action === 'merge'),
      })),
    ),
  );
};

const refusal = (reason: string, tag: string) => `Refused: ${reason}\nResult: ${tag}\n`;

// In the order that the command checks them. Each entry breaks its own check.
const checks: readonly { tag: string; changes: Partial<World> }[] = [
  { tag: 'not-ready', changes: { status: { mergeStateStatus: 'BEHIND' } } },
  { tag: 'no-grant', changes: { grant: undefined } },
  { tag: 'stacked', changes: { details: { baseRefName: 'parent' } } },
  { tag: 'not-verified', changes: { details: { body: '**Not verified:** Windows.' } } },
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

describe('fyr pr merge refusals', () => {
  it.effect.each(checks.map(({ tag }, index) => ({ tag, index })))(
    'refuses as $tag, before every later check, and merges nothing',
    ({ tag, index }) =>
      Effect.gen(function* () {
        const result = yield* runMerge(breakFrom(index));

        expect(result).toMatchObject({ exitCode: 1, stderr: '', mergeCalls: [] });
        expect(result.stdout).toMatch(new RegExp(`^Refused: .+\\nResult: ${tag}\\n$`, 'u'));
      }),
  );

  it.effect('names why the head is not ready', () =>
    Effect.gen(function* () {
      const result = yield* runMerge({ status: { isDraft: true, mergeStateStatus: 'BEHIND' } });
      const blockers = 'draft; merge state is BEHIND';

      expect(result.stdout).toBe(
        refusal(`fyr pr status does not call ${head} ready: ${blockers}`, 'not-ready'),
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
      const result = yield* runMerge({
        details: { isCrossRepository: true, headRepository: fork },
      });

      expect(result).toMatchObject({
        exitCode: 1,
        mergeCalls: [],
        stdout: refusal(
          `the head of the pull request is in ${named}, and a grant covers a branch of sQVe/fyr`,
          'no-grant',
        ),
      });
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
      const result = yield* runMerge(changes);

      expect(result).toMatchObject({
        exitCode: 1,
        mergeCalls: [],
        stdout: refusal(reason, 'no-grant'),
      });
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
      const result = yield* runMerge({
        allowed: { merge, squash: merge, rebase: false },
        configured,
      });

      expect(result).toMatchObject({
        exitCode: 1,
        mergeCalls: [],
        stdout: refusal(reason, 'merge-method'),
      });
    }),
  );

  it.effect.each([
    { tag: 'untriaged-finding', verdicts: {} },
    { tag: 'blocked-finding', verdicts: { '1': { verdict: 'blocked' } } },
  ])('refuses as $tag from the review records', ({ tag, verdicts }) =>
    Effect.gen(function* () {
      const result = yield* runMerge({ round: { ...round, findings: ['1'], verdicts } });

      expect(result).toMatchObject({ exitCode: 1, mergeCalls: [] });
      expect(result.stdout).toMatch(new RegExp(`\\nResult: ${tag}\\n$`, 'u'));
    }),
  );
});

const failGh = (message: string) => (): never => {
  throw new GhCommandError({ message, exitStatus: 1 });
};

describe('fyr pr merge', () => {
  it.effect.each([
    { method: 'merge', allowed: { merge: true, squash: false, rebase: false } },
    { method: 'squash', allowed: { merge: false, squash: true, rebase: false } },
    { method: 'rebase', allowed: { merge: false, squash: false, rebase: true } },
  ])('merges the head with $method, the one allowed method', ({ method, allowed }) =>
    Effect.gen(function* () {
      const result = yield* runMerge({ allowed });

      expect(result).toMatchObject({
        exitCode: 0,
        stdout: `Merge: ${mergeCommit}\n`,
        stderr: '',
        mergeCalls: [['pr', 'merge', '30', '--match-head-commit', head, `--${method}`]],
      });
    }),
  );

  it.effect('merges with the method that git config names among several allowed ones', () =>
    Effect.gen(function* () {
      const result = yield* runMerge({
        allowed: { merge: true, squash: true, rebase: true },
        configured: 'rebase',
      });

      expect(result.mergeCalls).toEqual([
        ['pr', 'merge', '30', '--match-head-commit', head, '--rebase'],
      ]);
    }),
  );

  it.effect('reads the merged pull request back by its number', () =>
    Effect.gen(function* () {
      const result = yield* runMerge();

      expect(result.ghCalls.at(-1)).toEqual([
        'api',
        'graphql',
        '-F',
        'owner={owner}',
        '-F',
        'name={repo}',
        '-F',
        'number=30',
        '-f',
        expect.stringContaining('isInMergeQueue'),
      ]);
    }),
  );

  it.effect('reports a pull request that joined a merge queue', () =>
    Effect.gen(function* () {
      const result = yield* runMerge({
        merged: () => ({
          ...mergedPullRequest,
          state: 'OPEN',
          isInMergeQueue: true,
          mergeCommit: null,
        }),
      });

      expect(result).toMatchObject({ exitCode: 1, stdout: 'Result: merge-queued\n' });
    }),
  );

  it.effect('reports a head that GitHub says changed', () =>
    Effect.gen(function* () {
      const result = yield* runMerge({
        merge: () => {
          throw new GhCommandError({
            message:
              'GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)',
            exitStatus: 1,
          });
        },
      });

      expect(result).toMatchObject({ exitCode: 1, stdout: 'Result: head-changed\n' });
    }),
  );

  const openPullRequest = { ...mergedPullRequest, state: 'OPEN', mergeCommit: null };

  it.effect.each([
    {
      case: 'gh fails and the pull request stays open',
      changes: { merge: failGh('HTTP 502'), merged: () => openPullRequest },
      reason: 'HTTP 502',
    },
    {
      case: 'gh succeeds and the pull request stays open',
      changes: { merged: () => openPullRequest },
      reason: 'the pull request is open and in no merge queue',
    },
    {
      case: 'the read after the merge fails',
      changes: { merged: failGh('the read failed') },
      reason: 'the read failed',
    },
    {
      case: 'GitHub names no merge commit',
      changes: { merged: () => ({ ...mergedPullRequest, mergeCommit: null }) },
      reason: 'GitHub names no merge commit',
    },
    {
      case: 'the pull request merged at another head',
      changes: { merged: () => ({ ...mergedPullRequest, headRefOid: commitAt(4) }) },
      reason: `the pull request is merged at ${commitAt(4)}, not at ${head}`,
    },
    {
      case: 'the merge call hits a bug',
      changes: {
        merge: (): never => {
          throw new Error('a bug');
        },
      },
      reason: 'a bug',
    },
  ])('exits 5 with an unknown outcome when $case', ({ changes, reason }) =>
    Effect.gen(function* () {
      const result = yield* runMerge(changes);

      expect(result).toMatchObject({
        exitCode: 5,
        stdout: `Unknown: the outcome of the merge is unknown: ${reason}\nResult: unknown\n`,
      });
    }),
  );

  it.effect('reports the merge commit when gh fails after GitHub merged the head', () =>
    Effect.gen(function* () {
      const result = yield* runMerge({ merge: failGh('the connection closed') });

      expect(result).toMatchObject({ exitCode: 0, stdout: `Merge: ${mergeCommit}\n` });
    }),
  );

  it.effect('stops with exit 2 and merges nothing when the comparison of a rebase fails', () =>
    Effect.gen(function* () {
      const result = yield* runMerge({
        round: { ...round, report: `${mergeBase}..${commitAt(3)}.md`, head: commitAt(3) },
        comparisonError: 'git is broken',
      });

      expect(result).toMatchObject({
        exitCode: 2,
        stdout: '',
        stderr: 'fyr: pr merge stopped: git is broken\n',
        mergeCalls: [],
      });
    }),
  );

  it.effect('stops with exit 2 and merges nothing when a read of gh fails', () =>
    Effect.gen(function* () {
      const result = yield* runMerge({ status: { state: 'UNHEARD_OF' } });

      expect(result).toMatchObject({
        exitCode: 2,
        stdout: '',
        stderr: "fyr: pr merge stopped: gh returned an unknown pull request state: 'UNHEARD_OF'\n",
        mergeCalls: [],
      });
    }),
  );

  it.effect.each([
    { mergeArguments: ['--token', token], problem: 'pr merge needs a pull request number' },
    { mergeArguments: ['30'], problem: 'pr merge needs --token <token>' },
    { mergeArguments: ['30', '--token'], problem: '--token needs a value' },
    {
      mergeArguments: ['thirty', '--token', token],
      problem: "'thirty' is not a pull request number",
    },
    {
      mergeArguments: ['30', '31', '--token', token],
      problem: "unexpected argument '31' for pr merge",
    },
    {
      mergeArguments: ['30', '--token', token, '--admin'],
      problem: "unknown option '--admin' for pr merge",
    },
  ])('rejects $mergeArguments without running gh', ({ mergeArguments, problem }) =>
    Effect.gen(function* () {
      const result = yield* runMerge({}, mergeArguments);

      expect(result).toMatchObject({
        exitCode: 2,
        stdout: '',
        stderr: `fyr: ${problem}\n${usage}`,
        ghCalls: [],
      });
    }),
  );
});
