import { Effect } from 'effect';

import { findDigestProblem } from '../../core/digest.ts';
import { Git, readCurrentBranch, runGitWith } from '../../core/git.ts';
import type { BranchPullRequest } from '../../core/pr/gh/gh.ts';
import { checkParent, compareWithApproved } from '../../core/pr/parent/parent.ts';
import type { ParentReport } from '../../core/pr/parent/parent.ts';
import { parseOptions } from '../options.ts';
import { writeStop } from '../output.ts';
import type { CliOutput } from '../output.ts';
import type { CliEffects, RejectPrArguments } from './pr.ts';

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

  const sha256 = parsed.values.get('--sha256');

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

const runPrParent = (
  base: string,
  request: ParentRequest,
  output: CliOutput,
  effects: CliEffects,
): number => {
  try {
    const currentBranch = readCurrentBranch.pipe(
      Effect.provideService(Git, { run: runGitWith(effects.runGit) }),
    );

    const head = request.head ?? Effect.runSync(currentBranch);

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
    return writeStop(output, 'pr parent', error);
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
