import { readFileSync } from 'node:fs';

import { GhCommandError } from '../src/core/pr/gh/gh.ts';
import type { RunGh } from '../src/core/pr/gh/gh.ts';
import { branchNode, makeBranchesResponse } from './parentFakes.ts';
import { connection } from './pullRequestResponse.ts';

// One open pull request of the branch that the test publishes.
export interface FakePullRequest {
  number: number;
  title: string;
  body: string;
  isDraft: boolean;
  // `null` for a deleted account, and for a deleted fork.
  author: string | null;
  base: string;
  headRepository: string | null;
}

type GhWriteKind = 'create' | 'edit' | 'ready';

// `isApplied` says whether GitHub holds the write although the call failed, and `message` what gh
// prints, which defaults to a lost answer.
interface FailedWrite {
  kind: GhWriteKind;
  isApplied: boolean;
  message?: string;
}

export interface PublishGitHub {
  pullRequests: FakePullRequest[];
  // The repository that gh uses, as `owner/name`.
  defaultRepository: string;
  // The commit that a branch of a repository, as `owner/name`, is at.
  findBranchHead: (repository: string, branch: string) => string | undefined;
  // Runs after each read of the pull requests of the head, as another actor would before the next
  // read.
  afterHeadsRead?: () => void;
  // The base of the plan is the head of a pull request, and gh has no `stack` command.
  isParentWithoutStackTools?: boolean;
  // Every call, reads included, each as its arguments.
  calls: string[][];
  // The write calls that reached GitHub, each as its arguments.
  writes: string[][];
  // The bodies that `gh pr create` read from its body file.
  createdBodies: string[];
  // The next write of this kind fails.
  failing?: FailedWrite | undefined;
  // Runs after each write call, as another actor would between two writes.
  afterWrite?: (kind: GhWriteKind) => void;
}

const repositoryUrlOf = ({ defaultRepository }: PublishGitHub): string =>
  `https://github.com/${defaultRepository}`;

const firstNumber = 30;

const readField = (ghArguments: string[], name: string): string | undefined =>
  ghArguments.find((argument) => argument.startsWith(`${name}=`))?.slice(name.length + 1);

// gh reads a `-F` value that starts with `@` from the file that it names.
const readTypedField = (ghArguments: string[], name: string): string | undefined => {
  const value = readField(ghArguments, name);

  if (value === undefined) {
    return undefined;
  }

  const flag = ghArguments[ghArguments.indexOf(`${name}=${value}`) - 1];
  const isFromFile = flag === '-F' && value.startsWith('@');

  return isFromFile ? readFileSync(value.slice(1), 'utf8') : value;
};

const readOption = (ghArguments: string[], name: string): string => {
  const index = ghArguments.indexOf(name);

  return index === -1 ? '' : (ghArguments[index + 1] ?? '');
};

const findPullRequest = (gitHub: PublishGitHub, number: number): FakePullRequest => {
  const found = gitHub.pullRequests.find((pullRequest) => pullRequest.number === number);

  if (found === undefined) {
    throw new Error(`the test has no pull request ${number}`);
  }

  return found;
};

const toHeadRepository = ({ headRepository }: FakePullRequest) =>
  headRepository === null ? null : { nameWithOwner: headRepository };

const isCrossRepository = (gitHub: PublishGitHub, { headRepository }: FakePullRequest): boolean =>
  headRepository !== gitHub.defaultRepository;

const toHeadNode = (gitHub: PublishGitHub, pullRequest: FakePullRequest) => ({
  number: pullRequest.number,
  id: `PR_${pullRequest.number}`,
  url: `${repositoryUrlOf(gitHub)}/pull/${pullRequest.number}`,
  title: pullRequest.title,
  body: pullRequest.body,
  isDraft: pullRequest.isDraft,
  author: pullRequest.author === null ? null : { login: pullRequest.author },
  baseRefName: pullRequest.base,
  headRepository: toHeadRepository(pullRequest),
  isCrossRepository: isCrossRepository(gitHub, pullRequest),
});

const answerHeads = (gitHub: PublishGitHub): string => {
  const nodes = gitHub.pullRequests.map((pullRequest) => toHeadNode(gitHub, pullRequest));
  const pullRequests = connection(nodes);
  const { defaultRepository } = gitHub;
  const url = repositoryUrlOf(gitHub);
  const repository = { nameWithOwner: defaultRepository, url, pullRequests };

  return JSON.stringify({ data: { viewer: { login: 'sQVe' }, repository } });
};

// A base other than the default branch can be the head of a parent.
const parentBranches = { base: [branchNode(7, { baseRefName: 'trunk' })], defaultBranch: 'trunk' };

const answerBranches = (gitHub: PublishGitHub): string =>
  makeBranchesResponse({
    head: gitHub.pullRequests.map((pullRequest) =>
      branchNode(pullRequest.number, {
        baseRefName: pullRequest.base,
        headRepository: toHeadRepository(pullRequest),
        isCrossRepository: isCrossRepository(gitHub, pullRequest),
      }),
    ),
    ...(gitHub.isParentWithoutStackTools === true ? parentBranches : {}),
  });

// gh fills `{owner}` and `{repo}` from the repository that it uses at the time of the call.
const readRepository = (gitHub: PublishGitHub, ghArguments: string[]): string => {
  const [defaultOwner, defaultName] = gitHub.defaultRepository.split('/');
  const owner = readField(ghArguments, 'owner')?.replace('{owner}', String(defaultOwner));
  const name = readField(ghArguments, 'name')?.replace('{repo}', String(defaultName));

  return `${String(owner)}/${String(name)}`;
};

const answerBranchHead = (gitHub: PublishGitHub, ghArguments: string[]): string => {
  const branch = (readField(ghArguments, 'ref') ?? '').replace('refs/heads/', '');
  const oid = gitHub.findBranchHead(readRepository(gitHub, ghArguments), branch);
  const answer = oid === undefined ? null : { target: { oid } };

  return JSON.stringify({ data: { repository: { ref: answer } } });
};

const answerQuery = (gitHub: PublishGitHub, ghArguments: string[]): string => {
  const query = readField(ghArguments, 'query') ?? '';

  if (query.includes('ref(qualifiedName: $ref)')) {
    return answerBranchHead(gitHub, ghArguments);
  }

  if (query.includes('head: pullRequests(')) {
    return answerBranches(gitHub);
  }

  if (query.includes('headRefName: $branch')) {
    const answer = answerHeads(gitHub);

    gitHub.afterHeadsRead?.();

    return answer;
  }

  return JSON.stringify({
    data: { repository: { nameWithOwner: 'sQVe/fyr', defaultBranchRef: { name: 'main' } } },
  });
};

const createFromArguments = (gitHub: PublishGitHub, ghArguments: string[]): void => {
  const body = readFileSync(readOption(ghArguments, '--body-file'), 'utf8');
  const [owner] = readOption(ghArguments, '--head').split(':');
  const [, repositoryName] = gitHub.defaultRepository.split('/');

  gitHub.createdBodies.push(body);

  gitHub.pullRequests.push({
    number: firstNumber + gitHub.pullRequests.length,
    title: readOption(ghArguments, '--title'),
    body,
    isDraft: ghArguments.includes('--draft'),
    author: 'sQVe',
    base: readOption(ghArguments, '--base'),
    headRepository: `${String(owner)}/${String(repositoryName)}`,
  });
};

const editFromArguments = (gitHub: PublishGitHub, ghArguments: string[]): void => {
  const id = readField(ghArguments, 'id') ?? '';
  const number = Number(id.slice('PR_'.length));
  const pullRequest = findPullRequest(gitHub, number);

  pullRequest.title = readField(ghArguments, 'title') ?? pullRequest.title;
  pullRequest.body = readTypedField(ghArguments, 'body') ?? pullRequest.body;
};

const readyFromArguments = (gitHub: PublishGitHub, ghArguments: string[]): void => {
  findPullRequest(gitHub, Number(ghArguments[2])).isDraft = ghArguments.includes('--undo');
};

const writers = {
  create: createFromArguments,
  edit: editFromArguments,
  ready: readyFromArguments,
};

const findWriteKind = (ghArguments: string[]): GhWriteKind | undefined => {
  const [command, subcommand] = ghArguments;
  const query = readField(ghArguments, 'query');

  if (command === 'pr') {
    return subcommand === 'create' ? 'create' : 'ready';
  }

  return query?.startsWith('mutation') === true ? 'edit' : undefined;
};

const write = (gitHub: PublishGitHub, kind: GhWriteKind, ghArguments: string[]): string => {
  const { failing } = gitHub;
  const isFailing = failing?.kind === kind;

  gitHub.writes.push(ghArguments);

  if (!isFailing || failing.isApplied) {
    writers[kind](gitHub, ghArguments);
  }

  gitHub.afterWrite?.(kind);

  if (isFailing) {
    gitHub.failing = undefined;

    const message = failing.message ?? 'the answer was lost';

    throw new GhCommandError({ message, exitStatus: 1 });
  }

  return '';
};

export const makePublishGitHub = (pullRequests: FakePullRequest[] = []): PublishGitHub => ({
  pullRequests,
  defaultRepository: 'sQVe/fyr',
  findBranchHead: () => undefined,
  calls: [],
  writes: [],
  createdBodies: [],
});

// A `gh` that answers every read of `fyr pr publish` from `gitHub` and applies each of its writes.
export const makePublishGh =
  (gitHub: PublishGitHub): RunGh =>
  (ghArguments) => {
    gitHub.calls.push(ghArguments);

    if (ghArguments[0] === 'stack') {
      throw new GhCommandError({ message: 'unknown command "stack" for "gh"', exitStatus: 1 });
    }

    const kind = findWriteKind(ghArguments);

    if (kind !== undefined) {
      return write(gitHub, kind, ghArguments);
    }

    return answerQuery(gitHub, ghArguments);
  };
