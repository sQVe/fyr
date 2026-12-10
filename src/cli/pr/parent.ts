import { Console, Effect } from 'effect';

import { findDigestProblem } from '../../core/digest.ts';
import { readCurrentBranch } from '../../core/git.ts';
import type { Git } from '../../core/git.ts';
import type { BranchPullRequest, Gh } from '../../core/pr/gh/gh.ts';
import { checkParent, compareWithApproved } from '../../core/pr/parent/parent.ts';
import type { ParentReport } from '../../core/pr/parent/parent.ts';
import { parseOptions } from '../options.ts';
import { printLines } from '../output.ts';
import type { PrArgumentHandling } from './pr.ts';
import { catchPrStops } from './stop.ts';

interface ParentRequest {
  base: string | undefined;
  head: string | undefined;
  // The digest of the first output, to compare this run with.
  sha256: string | undefined;
  isJson: boolean;
}

type ParsedRequest = { request: ParentRequest } | { problem: string };

const noStackToolsExitCode = 4;

const parentOptionNames = {
  values: ['--head', '--sha256'],
  flags: ['--json'],
  missingValue: {
    '--head': 'pr parent --head needs a branch',
    '--sha256': 'pr parent --sha256 needs the digest of the checked output',
  },
} as const;

const parseRequest = (parentArguments: string[]): ParsedRequest => {
  const parsed = parseOptions(parentArguments, parentOptionNames, 'pr parent');

  if ('problem' in parsed) {
    return parsed;
  }

  const [base, extraArgument] = parsed.positionals;

  if (extraArgument !== undefined) {
    return { problem: `unexpected argument '${extraArgument}' for pr parent` };
  }

  const head = parsed.values.get('--head');

  if (head === '') {
    return { problem: 'pr parent --head needs a branch, not an empty name' };
  }

  if (head?.startsWith('-') === true) {
    return { problem: 'pr parent --head needs a branch' };
  }

  const sha256 = parsed.values.get('--sha256');

  if (sha256?.startsWith('-') === true) {
    return { problem: 'pr parent --sha256 needs the digest of the checked output' };
  }

  if (sha256 !== undefined) {
    const problem = findDigestProblem(sha256, `'${sha256}'`);

    if (problem !== undefined) {
      return { problem };
    }
  }

  return {
    request: { base, head, sha256, isJson: parsed.flags.has('--json') },
  };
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

const runPrParent: (
  base: string,
  request: ParentRequest,
) => Effect.Effect<number, never, Gh | Git> = Effect.fn('runPrParent')(function* (
  base: string,
  request: ParentRequest,
) {
  const head = request.head ?? (yield* readCurrentBranch);

  if (head === undefined) {
    yield* Console.error('fyr: pr parent needs --head when no branch is checked out');

    return 2;
  }

  if (head === base) {
    yield* Console.error(`fyr: pr parent needs a head other than the base ${base}`);

    return 2;
  }

  const result = yield* checkParent(head, base);

  if (result.outcome === 'noStackTools') {
    yield* Console.error(`fyr: pr parent cannot do stack work: ${result.problem}`);

    return noStackToolsExitCode;
  }

  const { sha256 } = request;

  const report = sha256 === undefined ? result.report : compareWithApproved(result.report, sha256);

  const text = request.isJson ? toJsonReport(report) : describeReport(report);

  yield* printLines(text);

  return report.problems.length > 0 ? 1 : 0;
}, catchPrStops('parent'));

export const runPrParentCommand = (
  parentArguments: string[],
  ghRepository: string | undefined,
  reportArgumentProblem: PrArgumentHandling['reportArgumentProblem'],
): Effect.Effect<number, never, Gh | Git> => {
  const parsed = parseRequest(parentArguments);

  if ('problem' in parsed) {
    return reportArgumentProblem(parsed.problem);
  }

  const { base } = parsed.request;

  if (base === undefined) {
    return reportArgumentProblem('pr parent needs a base branch');
  }

  if (base === '') {
    return reportArgumentProblem('pr parent needs a base branch, not an empty name');
  }

  const isRepositoryOverridden = ghRepository !== undefined && ghRepository !== '';

  if (isRepositoryOverridden) {
    return Console.error(
      'fyr: pr parent reads the local repository, so it cannot run when GH_REPO is set',
    ).pipe(Effect.as(2));
  }

  return runPrParent(base, parsed.request);
};
