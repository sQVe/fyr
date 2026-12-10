import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { RunGit } from '../src/core/git.ts';
import type { RunGh } from '../src/core/pr/gh/gh.ts';
import { runGitIn } from './rebaseRepository.ts';
import {
  makeOpenPullRequestsResponse,
  makeSummaryResponse,
  pullRequestNode,
} from './stackResponse.ts';
import { makeTemporaryFolder } from './temporaryFolders.ts';

type LayerName = 'a' | 'b' | 'c';

type PullRequestNode = ReturnType<typeof pullRequestNode>;

export interface StackRepository {
  // Runs git in the checkout of `main`.
  runGit: RunGit;
  folders: Record<LayerName, string>;
  runIn: (layer: LayerName, gitArguments: string[]) => string;
  write: (layer: LayerName, file: string, text: string) => void;
  commit: (layer: LayerName, file: string, text: string) => string;
  head: (branch: string) => string;
  // The refs of the remote, which a push would change.
  remoteRefs: () => string;
  // Points both URLs of the remote at a missing folder, so that any fetch or push fails.
  breakRemote: () => void;
  // Makes git run a hook of that name that fails with `refused by <name>`.
  refuseWith: (hook: 'pre-rebase' | 'prepare-commit-msg') => void;
}

// Builds `main` with one branch per layer, `a` on `main`, `b` on `a` and `c` on `b`, each with one
// commit of its own file, each checked out in its own worktree and pushed to a bare remote.
export const makeStackRepository = (): StackRepository => {
  const root = makeTemporaryFolder('fyr-stack-');
  const remote = join(root, 'remote.git');
  const main = join(root, 'main');
  const folders = { a: join(root, 'a'), b: join(root, 'b'), c: join(root, 'c') };
  const runAtRoot = runGitIn(root);
  const runGit = runGitIn(main);

  const runIn = (layer: LayerName, gitArguments: string[]) =>
    runGitIn(folders[layer])(gitArguments);

  const write = (layer: LayerName, file: string, text: string) => {
    writeFileSync(join(folders[layer], file), text);
  };

  const head = (branch: string) => runGit(['rev-parse', `refs/heads/${branch}`]).trim();

  const commit = (layer: LayerName, file: string, text: string) => {
    write(layer, file, text);
    runIn(layer, ['add', file]);
    runIn(layer, ['commit', '--quiet', '-m', `write ${file}`]);

    return head(layer);
  };

  const addLayer = (layer: LayerName, parent: string) => {
    runGit(['worktree', 'add', '--quiet', '-b', layer, folders[layer], parent]);
    commit(layer, `${layer}.txt`, `${layer}\n`);
  };

  runAtRoot(['init', '--quiet', '--bare', remote]);
  runAtRoot(['init', '--quiet', '--initial-branch=main', main]);
  runGit(['commit', '--quiet', '--allow-empty', '-m', 'base']);
  addLayer('a', 'main');
  addLayer('b', 'a');
  addLayer('c', 'b');
  runGit(['remote', 'add', 'origin', remote]);
  runGit(['push', '--quiet', 'origin', 'main', 'a', 'b', 'c']);

  const remoteRefs = () => runGitIn(remote)(['for-each-ref']);

  const breakRemote = () => {
    const missing = join(root, 'missing.git');

    runGit(['remote', 'set-url', 'origin', missing]);
    runGit(['remote', 'set-url', '--push', 'origin', missing]);
  };

  const refuseWith = (name: 'pre-rebase' | 'prepare-commit-msg') => {
    const gitPath = ['rev-parse', '--path-format=absolute', '--git-path', `hooks/${name}`];
    const hook = runGit(gitPath).trim();

    writeFileSync(hook, `#!/bin/sh\necho "refused by ${name}" >&2\nexit 1\n`);
    chmodSync(hook, 0o755);
  };

  return { runGit, folders, runIn, write, commit, head, remoteRefs, breakRemote, refuseWith };
};

// The pull requests 1, 2 and 3 of the layers, as GitHub holds them after the push.
export const stackPullRequests = (repository: StackRepository): PullRequestNode[] => {
  const layers = [
    { number: 1, headRefName: 'a', baseRefName: 'main' },
    { number: 2, headRefName: 'b', baseRefName: 'a' },
    { number: 3, headRefName: 'c', baseRefName: 'b' },
  ];

  return layers.map(({ number, headRefName, baseRefName }) =>
    pullRequestNode(number, {
      headRefName,
      baseRefName,
      headRefOid: repository.head(headRefName),
    }),
  );
};

// Answers a summary for a number query and the open list for the other query. `hasNextPage` makes
// the open list claim a second page.
export const answerPullRequests =
  (nodes: PullRequestNode[], hasNextPage = false): RunGh =>
  (ghArguments) => {
    const numberArgument = ghArguments.find((argument) => argument.startsWith('number='));

    if (numberArgument === undefined) {
      const open = nodes.filter((node) => node['state'] === 'OPEN');

      return makeOpenPullRequestsResponse(open, hasNextPage);
    }

    const number = Number(numberArgument.slice('number='.length));
    const node = nodes.find((candidate) => candidate['number'] === number);

    return makeSummaryResponse(node ?? pullRequestNode(number));
  };
