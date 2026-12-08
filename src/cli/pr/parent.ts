import { readCurrentBranch } from '../../core/git.ts';
import { findDigestProblem } from '../../core/pr/feedback/feedback.ts';
import { checkParent, compareWithApproved } from '../../core/pr/parent/parent.ts';
import type { BranchPullRequest, ParentReport } from '../../core/pr/parent/parent.ts';
import { describeError } from '../output.ts';
import type { CliOutput } from '../output.ts';
import type { CliEffects, RejectPrArguments } from './pr.ts';

interface ParentRequest {
  base: string | undefined;
  head: string | undefined;
  // The digest of the output that the owner approved, to compare this run with.
  sha256: string | undefined;
  isJson: boolean;
}

type ParsedRequest = { request: ParentRequest } | { problem: string };

const noStackToolsExitCode = 4;

const readHead = (request: ParentRequest, words: string[]): string | undefined => {
  if (request.head !== undefined) {
    return 'pr parent takes --head once';
  }

  const value = words.shift();

  if (value === undefined || value.startsWith('-')) {
    return 'pr parent --head needs a branch';
  }

  if (value === '') {
    return 'pr parent --head needs a branch, not an empty name';
  }

  request.head = value;

  return undefined;
};

const readDigest = (request: ParentRequest, words: string[]): string | undefined => {
  if (request.sha256 !== undefined) {
    return 'pr parent takes --sha256 once';
  }

  const value = words.shift();

  if (value === undefined || value.startsWith('-')) {
    return 'pr parent --sha256 needs the digest of the approved output';
  }

  const problem = findDigestProblem(value, `'${value}'`);

  if (problem !== undefined) {
    return problem;
  }

  request.sha256 = value;

  return undefined;
};

// Takes the value of an option from the front of `words`.
const readOption = (
  request: ParentRequest,
  option: string,
  words: string[],
): string | undefined => {
  if (option === '--head') {
    return readHead(request, words);
  }

  if (option === '--sha256') {
    return readDigest(request, words);
  }

  if (option !== '--json') {
    return `unknown option '${option}' for pr parent`;
  }

  if (request.isJson) {
    return 'pr parent takes --json once';
  }

  request.isJson = true;

  return undefined;
};

const parseRequest = (parentArguments: string[]): ParsedRequest => {
  const request: ParentRequest = {
    base: undefined,
    head: undefined,
    sha256: undefined,
    isJson: false,
  };

  const words = [...parentArguments];

  for (let word = words.shift(); word !== undefined; word = words.shift()) {
    if (!word.startsWith('-')) {
      if (request.base !== undefined) {
        return { problem: `unexpected argument '${word}' for pr parent` };
      }

      request.base = word;

      continue;
    }

    const problem = readOption(request, word, words);

    if (problem !== undefined) {
      return { problem };
    }
  }

  return { request };
};

const describeStack = (pullRequest: BranchPullRequest): string => {
  const { stack } = pullRequest;

  if (stack === undefined) {
    return 'stack=none';
  }

  const place = `position=${String(stack.position)} size=${String(stack.size)}`;

  return `stack=${String(stack.number)} ${place} stack-base=${stack.baseRefName}`;
};

const describePullRequest = (pullRequest: BranchPullRequest | undefined): string => {
  if (pullRequest === undefined) {
    return 'none';
  }

  return `${String(pullRequest.number)} base=${pullRequest.baseRefName} ${describeStack(pullRequest)}`;
};

const describeRemote = ({ remote, remoteOwner }: ParentReport): string =>
  remote === undefined ? 'none' : `${remote} owner=${remoteOwner ?? 'none'}`;

const describeReport = (report: ParentReport): string => {
  const problems = report.problems.map((problem) => `Problem: ${problem}\n`).join('');

  return (
    `PR: ${describePullRequest(report.pullRequest)}\n` +
    `Parent: ${describePullRequest(report.parent)}\n` +
    `Link: ${report.link ?? 'none'}\n` +
    `Remote: ${describeRemote(report)}\n` +
    `Digest: ${report.digest}\n` +
    problems
  );
};

const toJsonPullRequest = (pullRequest: BranchPullRequest | undefined) => {
  if (pullRequest === undefined) {
    return null;
  }

  const { number, baseRefName, stack } = pullRequest;

  return { number, baseRefName, stack: stack ?? null };
};

const toJsonReport = (report: ParentReport): string => {
  const document = {
    head: report.head,
    base: report.base,
    remote: report.remote ?? null,
    remoteOwner: report.remoteOwner ?? null,
    pullRequest: toJsonPullRequest(report.pullRequest),
    parent: toJsonPullRequest(report.parent),
    link: report.link ?? null,
    digest: report.digest,
    problems: report.problems,
  };

  return `${JSON.stringify(document, null, 2)}\n`;
};

const runPrParent = (
  base: string,
  request: ParentRequest,
  output: CliOutput,
  effects: CliEffects,
): number => {
  try {
    const head = request.head ?? readCurrentBranch(effects.runGit);

    if (head === undefined) {
      output.stderr('fyr: pr parent needs --head when no branch is checked out\n');

      return 2;
    }

    if (head === base) {
      output.stderr(`fyr: pr parent needs a head other than the base ${base}\n`);

      return 2;
    }

    const result = checkParent(head, base, effects);

    if (result.outcome === 'noStackTools') {
      output.stderr(`fyr: pr parent cannot do stack work: ${result.problem}\n`);

      return noStackToolsExitCode;
    }

    const { sha256 } = request;

    const report =
      sha256 === undefined ? result.report : compareWithApproved(result.report, sha256);

    const text = request.isJson ? toJsonReport(report) : describeReport(report);

    output.stdout(text);

    return report.problems.length > 0 ? 1 : 0;
  } catch (error) {
    output.stderr(`fyr: pr parent stopped: ${describeError(error)}\n`);

    return 2;
  }
};

export const runPrParentCommand = (
  parentArguments: string[],
  output: CliOutput,
  effects: CliEffects,
  rejectArguments: RejectPrArguments,
): number => {
  const parsed = parseRequest(parentArguments);

  if ('problem' in parsed) {
    return rejectArguments(parsed.problem);
  }

  const { base } = parsed.request;

  if (base === undefined) {
    return rejectArguments('pr parent needs a base branch');
  }

  if (base === '') {
    return rejectArguments('pr parent needs a base branch, not an empty name');
  }

  const isRepositoryOverridden = effects.ghRepository !== undefined && effects.ghRepository !== '';

  if (isRepositoryOverridden) {
    output.stderr(
      'fyr: pr parent reads the local repository, so it cannot run when GH_REPO is set\n',
    );

    return 2;
  }

  return runPrParent(base, parsed.request, output, effects);
};
