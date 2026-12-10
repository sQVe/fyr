import { Effect, FileSystem, Schema } from 'effect';
import type { PlatformError } from 'effect';

import { findStateFolder } from '../../git.ts';
import type { Git } from '../../git.ts';
import { holdLock } from '../../lock.ts';
import type { Lock } from '../../lock.ts';
import { describePlatformError } from '../../platformError.ts';
import type { Gh } from '../gh/gh.ts';
import { parseBaseline } from './baseline.ts';
import { inputError, readInput, toJsonFile } from './json.ts';
import type { JsonFile } from './json.ts';
import { parsePlan } from './plan.ts';
import type { PublishPlan } from './plan.ts';
import { checkPlan } from './preflight.ts';
import type { PreflightError } from './preflight.ts';
import { describeProblems, describeReports } from './preview.ts';
import type { Preview } from './preview.ts';
import { findResultTag, resultTags } from './result.ts';
import { sendWrites } from './send.ts';
import type { SendResult } from './send.ts';
import type { Problem } from './targets.ts';
import { planWrites } from './writes.ts';
import type { PlannedWrites } from './writes.ts';

interface Stopped {
  outcome: 'stopped';
  problems: Problem[];
}

export type PreviewResult = ({ outcome: 'clear' } & Preview) | Stopped;

// `stopped` sent nothing. A publish that sent a write reports every write of the plan.
export type PublishResult = Stopped | SendResult;

type PublishError = PreflightError | PlatformError.PlatformError;

export class PublishLockError extends Schema.TaggedError<
  PublishLockError,
  { readonly brand: unique symbol }
>()('PublishLockError', { message: Schema.String }) {}

// The lock stayed after a publish. `reports` and `tag` say what the publish did before that.
export class PublishReleaseError extends Schema.TaggedError<
  PublishReleaseError,
  { readonly brand: unique symbol }
>()('PublishReleaseError', {
  message: Schema.String,
  reports: Schema.String,
  tag: Schema.Literals(resultTags),
}) {}

const describeResult = (result: PublishResult): string =>
  result.outcome === 'stopped' ? describeProblems(result.problems) : describeReports(result);

const readJsonFile = (
  path: string,
  name: string,
): Effect.Effect<JsonFile, PlatformError.PlatformError, FileSystem.FileSystem> =>
  Effect.flatMap(Effect.service(FileSystem.FileSystem), (files) =>
    Effect.map(files.readFile(path), (bytes) => toJsonFile(bytes, path, name)),
  );

// The plan names the digest of the document it was judged from. A document that changed since is
// another baseline, so the plan no longer says what was judged.
const loadWrites = Effect.fn('loadWrites')(function* (
  plan: PublishPlan,
): Effect.fn.Return<PlannedWrites, PublishError, FileSystem.FileSystem> {
  const { path, sha256 } = plan.document;
  const file = yield* readJsonFile(path, 'the document');

  if (file.digest !== sha256) {
    return yield* inputError(
      `the document ${path} has the digest ${file.digest}, and the plan names ${sha256}`,
    );
  }

  return yield* readInput(() => planWrites(plan, parseBaseline(file.parse())));
});

// Checks a plan against the pull request and writes nothing. The digest in its answer names this
// exact plan file to a later publish.
export const previewPublish = Effect.fn('previewPublish')(function* (
  planPath: string,
): Effect.fn.Return<PreviewResult, PublishError, Gh | Git | FileSystem.FileSystem> {
  const file = yield* readJsonFile(planPath, 'the plan');
  const plan = yield* readInput(() => parsePlan(file.parse()));
  const writes = yield* loadWrites(plan);
  const preflight = yield* checkPlan(writes);

  if (preflight.outcome === 'stopped') {
    return preflight;
  }

  return {
    outcome: 'clear',
    url: writes.pullRequest.url,
    writes: preflight.writes,
    digest: file.digest,
  };
});

// The plan file must have `digest`, which is the plan file that was previewed.
const loadPreviewedWrites = Effect.fn('loadPreviewedWrites')(function* (
  planPath: string,
  digest: string,
): Effect.fn.Return<PlannedWrites, PublishError, FileSystem.FileSystem> {
  const file = yield* readJsonFile(planPath, 'the plan');

  if (file.digest !== digest) {
    return yield* inputError(
      `the plan ${planPath} has the digest ${file.digest}, and the given digest is ${digest}; ` +
        'preview the plan again',
    );
  }

  const plan = yield* readInput(() => parsePlan(file.parse()));

  return yield* loadWrites(plan);
});

// Publishes the plan file that has `digest`, which is the one that was previewed. The lock allows
// one publish per pull request among checkouts that share the same Git common folder.
export const publishFeedback: (
  planPath: string,
  digest: string,
) => Effect.Effect<
  PublishResult,
  PublishError | PublishLockError | PublishReleaseError,
  Gh | Git | FileSystem.FileSystem | Lock
> = Effect.fn('publishFeedback')(function* (planPath: string, digest: string) {
  const writes = yield* loadPreviewedWrites(planPath, digest);
  const { id, url } = writes.pullRequest;
  const folder = yield* findStateFolder('pr-feedback');

  const lock = yield* holdLock(
    folder,
    id,
    (holder) =>
      new PublishLockError({ message: `process ${holder} already publishes feedback on ${url}` }),
  );

  const preflight = yield* checkPlan(writes);

  const result: PublishResult =
    preflight.outcome === 'stopped'
      ? preflight
      : yield* sendWrites(preflight.writes, writes, preflight.live);

  // A lock that stays must not hide the writes that went out before it.
  yield* lock.release.pipe(
    Effect.mapError(
      (error) =>
        new PublishReleaseError({
          message: describePlatformError(error),
          reports: describeResult(result),
          tag: findResultTag(result),
        }),
    ),
  );

  return result;
}, Effect.scoped);
