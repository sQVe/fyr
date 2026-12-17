import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { Effect, Layer } from 'effect';
import type { FileSystem } from 'effect';
import { expect } from 'vitest';

import type { Git, RunGit } from '../src/core/git.ts';
import { Lock } from '../src/core/lock.ts';
import type { Gh, HeadPullRequest } from '../src/core/pr/gh/gh.ts';
import type { PublishPlan } from '../src/core/pr/publish/plan.ts';
import {
  describeReports,
  previewPublish,
  publishPullRequest,
} from '../src/core/pr/publish/publish.ts';
import type { PublishWrite } from '../src/core/pr/publish/writes.ts';
import { CommandFailureError } from '../src/core/process.ts';
import { describeProblems } from '../src/core/publish/publish.ts';
import type { PreviewResult, PublishResult } from '../src/core/publish/publish.ts';
import { runCliEffect, unusedPaths, withCliServices } from './cliHarness.ts';
import type { CliResult } from './cliHarness.ts';
import { withGh } from './ghService.ts';
import { withGit } from './gitService.ts';
import { makePublishGh, makePublishGitHub } from './publishGitHub.ts';
import type { FakePullRequest, PublishGitHub } from './publishGitHub.ts';
import { makeRebase } from './rebaseRepository.ts';
import { makeTemporaryFolder } from './temporaryFolders.ts';
import { withTime } from './waitServices.ts';

type JsonRecord = Record<string, unknown>;

type PublishFailure = Effect.Error<ReturnType<typeof publishPullRequest>>;

export interface PublishWorld {
  gitHub: PublishGitHub;
  runGit: RunGit;
  git: RunGit;
  // The commit to publish, and the one before it on the branch.
  head: string;
  earlier: string;
  // Each `git push` that ran.
  pushes: string[][];
  // The wall clock, which a test moves to let a grant expire.
  time: number;
  // The next push fails before it reaches the remote.
  isPushFailing: boolean;
  // Runs after a push, as another actor would between two writes.
  afterPush?: () => void;
  remoteHead: () => string | undefined;
  pushToRemote: (commit: string) => void;
  // Another actor moves the branch on the remote to the tip of `main`.
  moveRemoteBranch: () => void;
}

export interface PlanFiles {
  planPath: string;
  parentPath: string;
  digest: string;
}

const branch = 'feat/read';

const pushUrl = 'https://github.com/sQVe/fyr.git';

const startedAt = Date.UTC(2026, 11, 10, 10, 0, 0);

export const digestOf = (text: string): string => createHash('sha256').update(text).digest('hex');

// A plan that creates a ready pull request.
const createPlan = {
  version: 1 as const,
  repository: 'sQVe/fyr',
  branch,
  base: 'main',
  lease: null,
  pullRequest: null,
  title: 'feat: read',
  body: 'Reads the thing.\n',
  draft: false,
};

// That plan with `changes` laid over it, for a decision that reads no file and no commit.
export const publishPlanOf = (changes: Partial<PublishPlan> = {}): PublishPlan => ({
  ...createPlan,
  parent: { path: '/parent.json', sha256: 'a'.repeat(64) },
  head: '1'.repeat(40),
  ...changes,
});

// An open pull request that holds every value of that plan, as gh reads it.
export const headPullRequestOf = (changes: Partial<HeadPullRequest> = {}): HeadPullRequest => ({
  number: 30,
  id: 'PR_30',
  url: 'https://github.com/sQVe/fyr/pull/30',
  title: createPlan.title,
  body: createPlan.body,
  isDraft: createPlan.draft,
  author: 'sQVe',
  baseRefName: createPlan.base,
  headRepository: 'sQVe/fyr',
  isCrossRepository: false,
  ...changes,
});

// What the plan says about `pullRequest` as it was read.
export const asRead = ({
  number,
  title,
  body,
  isDraft,
}: Pick<FakePullRequest, 'number' | 'title' | 'body' | 'isDraft'>): NonNullable<
  PublishPlan['pullRequest']
> => ({ number, title, bodySha256: digestOf(body), isDraft });

// A checkout whose `origin` is the repository on GitHub, with the branch to publish. The remote
// calls of git go to a bare repository on disk, so that git itself judges each push and its lease.
export const makePublishWorld = (pullRequests: FakePullRequest[] = []): PublishWorld => {
  const { repository, oldHead } = makeRebase();
  const remote = makeTemporaryFolder('fyr-remote-');
  const git = repository.runGit;
  const earlier = git(['rev-parse', `${oldHead}~1`]).trim();

  git(['init', '--quiet', '--bare', remote]);
  git(['remote', 'add', 'origin', pushUrl]);
  git(['switch', '--quiet', '--create', branch, oldHead]);

  const world: PublishWorld = {
    gitHub: makePublishGitHub(pullRequests),
    git,
    head: oldHead,
    earlier,
    pushes: [],
    time: startedAt,
    isPushFailing: false,
    runGit: (gitArguments, environment) => {
      const isRemoteCall = gitArguments.includes('push') || gitArguments.includes('ls-remote');

      if (!isRemoteCall) {
        return git(gitArguments, environment);
      }

      if (gitArguments.includes('push')) {
        world.pushes.push(gitArguments);

        if (world.isPushFailing) {
          world.isPushFailing = false;

          throw new CommandFailureError('the remote end hung up', 128);
        }
      }

      const local = gitArguments.map((argument) =>
        argument.startsWith('https://github.com/') ? remote : argument,
      );

      if (!local.includes(remote)) {
        throw new Error(`the test has no remote for git ${gitArguments.join(' ')}`);
      }

      const output = git(local, environment);

      if (gitArguments.includes('push')) {
        world.afterPush?.();
      }

      return output;
    },
    remoteHead: () => {
      const listing = git(['ls-remote', remote, `refs/heads/${branch}`]);
      const [commit] = listing.split('\t');

      return commit === '' ? undefined : commit;
    },
    pushToRemote: (commit) => {
      git(['push', '--quiet', '--force', remote, `${commit}:refs/heads/${branch}`]);
    },
    moveRemoteBranch: () => {
      git(['push', '--quiet', '--force', remote, `main:refs/heads/${branch}`]);
    },
  };

  // GitHub holds each branch of the repository at the commit of the local branch, until a test says
  // otherwise. `for-each-ref` would also match `refs/heads/<name>/...`.
  world.gitHub.findBranchHead = (askedRepository, name) => {
    if (askedRepository !== world.gitHub.defaultRepository) {
      return undefined;
    }

    return git(['branch', '--list', '--format=%(objectname)', name]).trim() || undefined;
  };

  return world;
};

const timeOf = (world: PublishWorld) =>
  withTime({ now: () => 0, sleep: () => undefined, wall: () => world.time });

// Runs `effect` in the checkout of `world`, with real files. Its pauses return at once.
export const withWorld =
  (world: PublishWorld) =>
  <Value, Failure>(
    effect: Effect.Effect<Value, Failure, Gh | Git | FileSystem.FileSystem | Lock>,
  ): Effect.Effect<Value, Failure> =>
    effect.pipe(
      withGh(makePublishGh(world.gitHub)),
      withGit(world.runGit),
      timeOf(world),
      Effect.provide(Layer.provideMerge(Lock.layer, NodeFileSystem.layer)),
    );

// Runs fyr in the checkout of `world`, in a runtime of its own, so each run captures only what it
// prints. Its pauses return at once.
export const runFyr = (world: PublishWorld, cliArguments: string[]): Effect.Effect<CliResult> => {
  const run = runCliEffect(cliArguments, unusedPaths, { runGh: makePublishGh(world.gitHub) }).pipe(
    withGit(world.runGit),
    timeOf(world),
    withCliServices,
  );

  return Effect.promise(() => Effect.runPromise(run));
};

export const publishPreviewed = (
  world: PublishWorld,
  { planPath, digest }: { planPath: string; digest: string },
): Effect.Effect<CliResult> => runFyr(world, ['pr', 'publish', planPath, '--sha256', digest]);

export const previewInWorld = (
  world: PublishWorld,
  { planPath }: { planPath: string },
  token?: string,
): Effect.Effect<PreviewResult<PublishWrite>, PublishFailure> =>
  previewPublish(planPath, token).pipe(withWorld(world));

export const publishInWorld = (
  world: PublishWorld,
  { planPath, digest }: { planPath: string; digest: string },
  token?: string,
): Effect.Effect<PublishResult<PublishWrite>, PublishFailure> =>
  publishPullRequest(planPath, digest, token).pipe(withWorld(world));

// What a publish prints of its result, before the result line.
export const describeResult = (result: PublishResult<PublishWrite>): string =>
  result.outcome === 'stopped' ? describeProblems(result.problems) : describeReports(result);

export const expectNoWrite = (world: PublishWorld, remoteHead: string | undefined): void => {
  expect(world.pushes).toEqual([]);
  expect(world.gitHub.writes).toEqual([]);
  expect(world.remoteHead()).toBe(remoteHead);
};

// Each write call of gh, by name.
export const writeNames = (world: PublishWorld): string[] =>
  world.gitHub.writes.map((ghArguments) =>
    ghArguments[0] === 'pr' ? ghArguments.slice(0, 2).join(' ') : 'edit',
  );

// Writes a file and gives its digest.
const writeJson = (path: string, value: unknown): string => {
  const text = `${JSON.stringify(value, null, 2)}\n`;

  writeFileSync(path, text);

  return digestOf(text);
};

// Writes what `fyr pr parent main --json` prints now, and a plan that names it. `changes` are laid
// over a plan that creates a ready pull request from a branch that the remote lacks.
export const writePublishPlan = (
  world: PublishWorld,
  changes: JsonRecord = {},
): Effect.Effect<PlanFiles> =>
  Effect.gen(function* () {
    const folder = makeTemporaryFolder('fyr-pr-publish-');
    const parentPath = join(folder, 'parent.json');
    const planPath = join(folder, 'plan.json');
    const parent = yield* runFyr(world, ['pr', 'parent', 'main', '--head', branch, '--json']);

    writeFileSync(parentPath, parent.stdout);

    const digest = writeJson(planPath, {
      ...createPlan,
      parent: { path: parentPath, sha256: digestOf(parent.stdout) },
      head: world.head,
      ...changes,
    });

    return { planPath, parentPath, digest };
  });

// Changes the saved parent output, and names its new digest in the plan.
export const editSavedParent = (
  { planPath, parentPath }: PlanFiles,
  change: (text: string) => string,
): PlanFiles => {
  const parentText = readFileSync(parentPath, 'utf8');
  const editedParent = change(parentText);
  const parentDigest = digestOf(parentText);
  const editedDigest = digestOf(editedParent);
  const planText = readFileSync(planPath, 'utf8').replace(parentDigest, editedDigest);

  writeFileSync(parentPath, editedParent);
  writeFileSync(planPath, planText);

  return { planPath, parentPath, digest: digestOf(planText) };
};

export const existingPullRequest = (changes: Partial<FakePullRequest> = {}): FakePullRequest => ({
  number: 30,
  title: 'feat: read',
  body: 'Old body.\n',
  isDraft: true,
  author: 'sQVe',
  base: 'main',
  headRepository: 'sQVe/fyr',
  ...changes,
});

// A world whose branch is on the remote at the earlier commit, with a draft pull request, and a plan
// that pushes, edits the title and body, and marks it ready.
export const makeUpdate: Effect.Effect<PlanFiles & { world: PublishWorld }> = Effect.gen(
  function* () {
    const pullRequest = existingPullRequest();
    const world = makePublishWorld([pullRequest]);

    world.pushToRemote(world.earlier);

    const files = yield* writePublishPlan(world, {
      lease: world.earlier,
      pullRequest: asRead(pullRequest),
      title: 'feat: read all',
      body: 'New body.\n',
      draft: false,
    });

    return { world, ...files };
  },
);

const digestPattern = /^Digest: (?<digest>.+)$/mu;

const tokenPattern = /^Token: (?<token>.+)$/mu;

// The token of a new grant for the branch, as the owner starts it.
export const startGrant = (world: PublishWorld): Effect.Effect<string> =>
  Effect.gen(function* () {
    world.git(['config', 'fyr.grant.max', 'full-stop']);

    const options = { branch, task: 'publish', words: 'full stop', source: 'owner' };
    const flags = Object.entries(options).flatMap(([name, value]) => [`--${name}`, value]);
    const start = ['grant', 'start', 'full-stop', ...flags];
    const preview = yield* runFyr(world, [...start, '--dry-run']);
    const digest = digestPattern.exec(preview.stdout)?.groups?.digest ?? '';
    const started = yield* runFyr(world, [...start, '--sha256', digest]);

    return tokenPattern.exec(started.stdout)?.groups?.token ?? '';
  });
