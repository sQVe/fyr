import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { Effect, FileSystem, Layer } from 'effect';

import type { Git, RunGit } from '../src/core/git.ts';
import { Lock } from '../src/core/lock.ts';
import { previewPublish, publishFeedback, readFeedback } from '../src/core/pr/feedback/feedback.ts';
import type { PublishResult } from '../src/core/pr/feedback/feedback.ts';
import type { Gh, RunGh } from '../src/core/pr/gh/gh.ts';
import { refuseGit } from './cliHarness.ts';
import { makeFeedbackGh } from './feedbackGh.ts';
import type { FeedbackGitHub } from './feedbackGh.ts';
import { account, page, reviewComment, reviewThread } from './feedbackResponse.ts';
import { withGh } from './ghService.ts';
import { withGit } from './gitService.ts';
import { makeRebase } from './rebaseRepository.ts';
import { makeTemporaryFolder } from './temporaryFolders.ts';
import { withTime } from './waitServices.ts';

type JsonRecord = Record<string, unknown>;

type Repository = ReturnType<typeof makeRebase>['repository'];

type PublishFailure = Effect.Error<ReturnType<typeof publishFeedback>>;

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

// What a publish runs in place of gh, git and its pauses.
export interface PublishFakes {
  runGh: RunGh;
  runGit: RunGit;
  sleep: (milliseconds: number) => void;
}

export const effectsWith = (runGh: RunGh, runGit: RunGit = refuseGit): PublishFakes => ({
  runGh,
  runGit,
  sleep: () => undefined,
});

// Runs `effect` with the real files, and with gh, git and pauses that `fakes` answer.
export const withPublishFakes =
  (fakes: PublishFakes) =>
  <Value, Failure, Services>(
    effect: Effect.Effect<Value, Failure, Services>,
  ): Effect.Effect<
    Value,
    Failure,
    Exclude<Exclude<Exclude<Services, Gh>, Git>, FileSystem.FileSystem>
  > =>
    effect.pipe(
      withGh(fakes.runGh),
      withGit(fakes.runGit),
      withTime({ now: () => 0, sleep: fakes.sleep }),
      Effect.provide(NodeFileSystem.layer),
    );

export const previewWith = (
  planPath: string,
  fakes: PublishFakes,
): Effect.Effect<Effect.Success<ReturnType<typeof previewPublish>>, PublishFailure> =>
  previewPublish(planPath).pipe(withPublishFakes(fakes));

// Publishes with the lock on the real files.
export const publishWithLock = (
  planPath: string,
  digest: string,
  fakes: PublishFakes,
): Effect.Effect<PublishResult, PublishFailure> =>
  publishFeedback(planPath, digest, 'accepted').pipe(
    Effect.provide(Lock.layer.pipe(Layer.provide(NodeFileSystem.layer))),
    withPublishFakes(fakes),
  );

// What a publish failed with. A publish that ends gives its result instead.
export const findPublishFailure = (
  planPath: string,
  digest: string,
  fakes: PublishFakes,
): Effect.Effect<PublishFailure, PublishResult> =>
  publishWithLock(planPath, digest, fakes).pipe(Effect.flip);

const threadComment = reviewComment('comment-1', account('mallory'));
const thread = reviewThread('thread-1', page([threadComment]));
const reply = { threadId: 'thread-1', body: 'Not worth changing.' };

export const publishThreadFixture = { threadComment, thread, reply, gitHub: { threads: [thread] } };

// Tests read a document at load time, where a file write would not run synchronously. The
// document only names the path of a log, so no log is written.
const skipLogWrites = FileSystem.layerNoop({
  makeTempDirectory: () => Effect.succeed('/logs'),
  writeFileString: () => Effect.void,
});

// The text of the document that `fyr pr feedback 30 --json` prints for what `gitHub` holds.
export const readDocumentText = (gitHub: FeedbackGitHub): string => {
  const reading = readFeedback(30, '/nonexistent/tmp').pipe(
    withGh(makeFeedbackGh(gitHub)),
    Effect.provide(skipLogWrites),
  );

  const document = Effect.runSync(reading);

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
// folder. `planChanges` are laid over a plan without a write.
export const writePlan = (planChanges: JsonRecord, gitHub: FeedbackGitHub): PlanFiles => {
  const folder = makeTemporaryFolder('fyr-publish-');
  const documentPath = join(folder, 'feedback.json');
  const planPath = join(folder, 'plan.json');
  const documentText = readDocumentText(gitHub);

  const plan = {
    version: 2,
    document: { path: documentPath, sha256: digestOf(documentText) },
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

const methodOptions = new Set(['--method', '-X']);
const fieldOptions = new Set(['--field', '--raw-field', '-f', '-F']);

const apiOptionsWithValues = new Set([
  ...methodOptions,
  ...fieldOptions,
  '--input',
  '--cache',
  '--header',
  '-H',
  '--hostname',
  '--jq',
  '-q',
  '--preview',
  '-p',
  '--template',
  '-t',
]);

const apiOption = /^(--[^=]+|-[A-Za-z])(?:=?([\s\S]+))?$/u;
const graphqlQuery = /^(?:[\s,]|#[^\r\n]*(?![^\r\n]))*(?:query\b|\{)/u;

const graphqlToken =
  /#[^\r\n]*|"""(?:\\"""|(?!""")[\s\S])*"""|"(?:\\[\s\S]|[^"\\])*"|[_A-Za-z][_0-9A-Za-z]*|[{}()]/gu;

const hasGraphqlMutation = (query: string): boolean => {
  let atDefinitionStart = true;
  let depth = 0;

  for (const [token] of query.matchAll(graphqlToken)) {
    if (token.startsWith('#')) {
      continue;
    }

    if (atDefinitionStart && token === 'mutation') {
      return true;
    }

    if (token === '{' || token === '(') {
      depth += 1;
    } else if (token === '}' || token === ')') {
      depth -= 1;
    }

    atDefinitionStart = token === '}' && depth === 0;
  }

  return false;
};

// GraphQL sends its query in the request body, so the HTTP method only identifies REST writes.
export const isReadCall = (ghArguments: string[]): boolean => {
  if (ghArguments[0] !== 'api') {
    return false;
  }

  let endpoint: string | undefined;
  let method: string | undefined;
  let query: string | undefined;
  let hasBody = false;

  for (let index = 1; index < ghArguments.length; index += 1) {
    const argument = ghArguments[index] ?? '';
    const [, option, attached] = apiOption.exec(argument) ?? [];

    if (option === undefined) {
      endpoint ??= argument;

      continue;
    }

    if (!apiOptionsWithValues.has(option)) {
      continue;
    }

    const value = attached ?? ghArguments[index + 1];

    if (attached === undefined) {
      index += 1;
    }

    if (methodOptions.has(option)) {
      method = value;
    }

    const isField = fieldOptions.has(option);

    hasBody ||= isField || option === '--input';

    if (isField && value?.startsWith('query=') === true) {
      query = value.slice('query='.length);
    }
  }

  if (endpoint === 'graphql') {
    return query !== undefined && graphqlQuery.test(query) && !hasGraphqlMutation(query);
  }

  return method === undefined ? !hasBody : method === 'GET';
};
