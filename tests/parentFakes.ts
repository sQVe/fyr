import type { RunGit } from '../src/core/git.ts';
import { GhCommandError } from '../src/core/pr/gh/gh.ts';
import type { RunGh } from '../src/core/pr/gh/gh.ts';
import { CommandFailureError } from '../src/core/process.ts';
import { connection } from './pullRequestResponse.ts';

type JsonRecord = Record<string, unknown>;

interface BranchesResponse {
  head?: JsonRecord[];
  base?: JsonRecord[];
  defaultBranch?: string;
  hasNextPage?: boolean;
  hasNextHeadPage?: boolean;
}

interface GhAnswers {
  branches: string;
  heads?: string;
  version?: string | Error;
  stacks?: string | Error;
}

interface GitState {
  currentBranch?: string;
  branches?: string[];
  config?: Record<string, string>;
  hasOrigin?: boolean;
}

export const stackNode = (
  number: number,
  position: number,
  size: number,
): { stack: JsonRecord; stackEntry: JsonRecord } => ({
  stack: { number, size, baseRefName: 'main' },
  stackEntry: { position },
});

export const branchNode = (number: number, changes: JsonRecord = {}): JsonRecord => ({
  number,
  baseRefName: 'main',
  headRefName: `branch-${String(number)}`,
  isCrossRepository: false,
  headRepository: { nameWithOwner: 'sQVe/fyr' },
  autoMergeRequest: null,
  mergeQueueEntry: null,
  stack: null,
  stackEntry: null,
  ...changes,
});

export const makeBranchesResponse = ({
  head = [],
  base = [],
  defaultBranch = 'main',
  hasNextPage = false,
  hasNextHeadPage = false,
}: BranchesResponse): string =>
  JSON.stringify({
    data: {
      repository: {
        owner: { login: 'sQVe' },
        name: 'fyr',
        url: 'https://github.com/sQVe/fyr',
        defaultBranchRef: { name: defaultBranch },
        head: connection(head, hasNextHeadPage),
        base: connection(base, hasNextPage),
      },
    },
  });

export const makeHeadsResponse = (nodes: JsonRecord[]): string =>
  JSON.stringify({ data: { repository: { pullRequests: connection(nodes) } } });

const refuse = (ghArguments: string[]): Error =>
  new GhCommandError({ message: `unexpected gh call: ${ghArguments.join(' ')}`, exitStatus: 1 });

const pickAnswer = (answers: GhAnswers, ghArguments: string[]): string | Error | undefined => {
  if (ghArguments[0] === 'stack') {
    return answers.version;
  }

  if (ghArguments[1]?.startsWith('repos/') === true) {
    return answers.stacks ?? '[]';
  }

  if (ghArguments.some((argument) => argument.startsWith('branch='))) {
    return answers.heads;
  }

  return answers.branches;
};

// Answers `gh stack --version`, the Stacks API, the read of one branch's heads and the read of both
// branches. A missing answer fails like gh does when it refuses.
export const fakeParentGh = (answers: GhAnswers, calls: string[][] = []): RunGh => {
  return (ghArguments) => {
    calls.push(ghArguments);

    const answer = pickAnswer(answers, ghArguments);

    if (answer === undefined) {
      throw refuse(ghArguments);
    }

    if (answer instanceof Error) {
      throw answer;
    }

    return answer;
  };
};

// Reads the key of `git config --get <key>`, or the remote of `git remote get-url --push --all <remote>`
// as `remote.<remote>.url`. Any other call is a mistake of the code under test.
const readGitKey = (gitArguments: string[]): string => {
  const [command, option, name, extra] = gitArguments;
  const isConfigRead = command === 'config' && option === '--get' && extra === undefined;
  const isUrlRead = command === 'remote' && option === 'get-url' && name === '--push';
  const remote = gitArguments[4];

  if (isConfigRead && name !== undefined) {
    return name;
  }

  if (isUrlRead && extra === '--all' && remote !== undefined) {
    return `remote.${remote}.url`;
  }

  throw new Error(`unexpected git call: ${gitArguments.join(' ')}`);
};

const remoteUrlPattern = /^remote\.(.+)\.url$/u;

const listRemotes = (settings: Record<string, string>): string =>
  Object.keys(settings)
    .flatMap((key) => remoteUrlPattern.exec(key)?.[1] ?? [])
    .map((name) => `${name}\n`)
    .join('');

// Answers the reads of the current branch, the local branches, the remotes, `git config --get` and
// the push URL of a remote. A remote exists when `config` has its URL. Git exits 1 for a config key
// that is not set.
export const fakeParentGit = (
  { currentBranch = 'feat/b', branches = [], config = {}, hasOrigin = true }: GitState,
  calls: string[][] = [],
): RunGit => {
  const origin = hasOrigin ? { 'remote.origin.url': 'git@github.com:sQVe/fyr.git' } : {};
  const settings: Record<string, string> = { ...origin, ...config };

  return (gitArguments) => {
    calls.push(gitArguments);

    const [command] = gitArguments;

    if (gitArguments.join(' ') === 'remote') {
      return listRemotes(settings);
    }

    if (command === 'rev-parse') {
      return 'false\n';
    }

    if (command === 'branch') {
      return `${currentBranch}\n`;
    }

    if (command === 'for-each-ref') {
      return branches.map((branch) => `${branch}\n`).join('');
    }

    const value = settings[readGitKey(gitArguments)];

    if (value === undefined) {
      throw new CommandFailureError(`git ${gitArguments.join(' ')} failed`, 1);
    }

    return `${value}\n`;
  };
};
