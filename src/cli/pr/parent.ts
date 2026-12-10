import { Console, Effect } from 'effect';

import { findDigestProblem } from '../../core/digest.ts';
import { readCurrentBranch } from '../../core/git.ts';
import type { Git } from '../../core/git.ts';
import type { BranchPullRequest, Gh } from '../../core/pr/gh/gh.ts';
import { checkParent, compareWithApproved } from '../../core/pr/parent/parent.ts';
import type { ParentReport } from '../../core/pr/parent/parent.ts';
import { readRequired } from '../options.ts';
import type { Command } from '../options.ts';
import { printLines } from '../output.ts';
import type { CliEffects } from './pr.ts';
import { isRepositoryOverridden } from './repositoryOverride.ts';
import { catchPrStops } from './stop.ts';

interface ParentRequest {
  head: string | undefined;
  // The digest of the first output, to compare this run with.
  sha256: string | undefined;
  isJson: boolean;
}

const noStackToolsExitCode = 4;

const missingHead = 'pr parent --head needs a branch';

const missingDigest = 'pr parent --sha256 needs the digest of the checked output';

const findBaseProblem = (base: string): string | undefined =>
  base === '' ? 'pr parent needs a base branch, not an empty name' : undefined;

const findHeadProblem = (head: string): string | undefined => {
  if (head === '') {
    return 'pr parent --head needs a branch, not an empty name';
  }

  return head.startsWith('-') ? missingHead : undefined;
};

const findSha256Problem = (sha256: string): string | undefined =>
  sha256.startsWith('-') ? missingDigest : findDigestProblem(sha256, `'${sha256}'`);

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

export const prParentCommand: Command<Pick<CliEffects, 'ghRepository'>, Gh | Git> = {
  spec: {
    name: 'pr parent',
    positionals: [
      { name: '<base>', missing: 'pr parent needs a base branch', check: findBaseProblem },
    ],
    options: [
      { name: '--head', value: '<branch>', missingValue: missingHead, check: findHeadProblem },
      {
        name: '--sha256',
        value: '<digest>',
        missingValue: missingDigest,
        check: findSha256Problem,
      },
      { name: '--json' },
    ],
    notes: ['exits 4 when stack work cannot run'],
  },
  run: ({ positionals: [base], values, flags }, { ghRepository }) => {
    if (isRepositoryOverridden(ghRepository)) {
      return Console.error(
        'fyr: pr parent reads the local repository, so it cannot run when GH_REPO is set',
      ).pipe(Effect.as(2));
    }

    const head = values.get('--head');
    const sha256 = values.get('--sha256');

    return runPrParent(readRequired(base, '<base>'), { head, sha256, isJson: flags.has('--json') });
  },
};
