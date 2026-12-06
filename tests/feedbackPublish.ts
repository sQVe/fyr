import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { readFeedback } from '../src/core/pr/feedback/feedback.ts';
import { makeFeedbackGh } from './feedbackGh.ts';
import type { FeedbackGitHub } from './feedbackGh.ts';
import { makeRebase } from './rebaseRepository.ts';
import { makeTemporaryFolder } from './temporaryFolders.ts';

type JsonRecord = Record<string, unknown>;

type Repository = ReturnType<typeof makeRebase>['repository'];

interface History {
  repository: Repository;
  runGit: Repository['runGit'];
  head: string;
  fix: string;
  rebasedHead: string;
}

interface PlanFiles {
  planPath: string;
  documentPath: string;
  // The SHA-256 digest of the plan file.
  digest: string;
}

// The text of the document that `fyr pr feedback 30 --json` prints for what `gitHub` holds.
export const readDocumentText = (gitHub: FeedbackGitHub): string => {
  const document = readFeedback(30, {
    runGh: makeFeedbackGh(gitHub),
    makeLogFolder: () => '/logs',
    writeFile: () => undefined,
  });

  return `${JSON.stringify(document, null, 2)}\n`;
};

// A repository whose pull request has `head` as its head. `fix` is one commit on top of it, and
// `rebasedHead` holds the commits of `head` on another base, so it is no descendant of `head`.
export const makeHistory = (): History => {
  const { repository, oldHead } = makeRebase();
  const rebasedHead = repository.head();

  repository.runGit(['switch', '--quiet', '--detach', oldHead]);

  const fix = repository.commit('fix.txt', 'fix\n', 'fix a point');

  return { repository, runGit: repository.runGit, head: oldHead, fix, rebasedHead };
};

const digestOf = (text: string): string => createHash('sha256').update(text).digest('hex');

// Writes the document that the read prints for `gitHub` and a plan that names it, both into a new
// folder. `planChanges` are laid over an approved plan without a write.
export const writePlan = (planChanges: JsonRecord, gitHub: FeedbackGitHub): PlanFiles => {
  const folder = makeTemporaryFolder('fyr-publish-');
  const documentPath = join(folder, 'feedback.json');
  const planPath = join(folder, 'plan.json');
  const documentText = readDocumentText(gitHub);

  const plan = {
    document: { path: documentPath, sha256: digestOf(documentText) },
    mode: 'approved',
    reruns: [],
    replies: [],
    resolves: [],
    ...planChanges,
  };

  const planText = `${JSON.stringify(plan, null, 2)}\n`;

  writeFileSync(documentPath, documentText);
  writeFileSync(planPath, planText);

  return { planPath, documentPath, digest: digestOf(planText) };
};

// Says whether a call of gh only reads: a query, or a GET of the REST API.
export const isReadCall = (ghArguments: string[]): boolean => {
  const isApiCall = ghArguments[0] === 'api';
  const method = ghArguments[ghArguments.indexOf('--method') + 1];
  const hasOtherMethod = ghArguments.includes('--method') && method !== 'GET';
  const isMutation = ghArguments.some((argument) => argument.startsWith('query=mutation'));

  return isApiCall && !hasOtherMethod && !isMutation;
};
