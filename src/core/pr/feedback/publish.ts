import { Effect, Schema } from 'effect';
import type { PlatformError } from 'effect';

import type { RunGit } from '../../git.ts';
import { Lock } from '../../lock.ts';
import type { RunGh } from '../gh/gh.ts';
import { parseBaseline } from './baseline.ts';
import { findLockFolder } from './git.ts';
import { readJsonFile } from './json.ts';
import type { ReadFile } from './json.ts';
import { parsePlan } from './plan.ts';
import type { PublishPlan } from './plan.ts';
import { checkPlan } from './preflight.ts';
import type { Preview } from './preview.ts';
import { sendWrites } from './send.ts';
import type { SendResult } from './send.ts';
import type { Problem } from './targets.ts';
import { planWrites } from './writes.ts';
import type { PlannedWrites } from './writes.ts';

export interface PublishEffects {
  runGh: RunGh;
  runGit: RunGit;
  readFile: ReadFile;
  sleep: (milliseconds: number) => void;
}

interface Stopped {
  outcome: 'stopped';
  problems: Problem[];
}

export type PreviewResult = ({ outcome: 'clear' } & Preview) | Stopped;

// `stopped` sent nothing. A publish that sent a write reports every write of the plan.
export type PublishResult = Stopped | SendResult;

export class PublishLockError extends Schema.TaggedError<
  PublishLockError,
  { readonly brand: unique symbol }
>()('PublishLockError', { message: Schema.String }) {}

// The plan names the digest of the document it was judged from. A document that changed since is
// another baseline, so the plan no longer says what was judged.
const loadWrites = (plan: PublishPlan, readFile: ReadFile): PlannedWrites => {
  const { path, sha256 } = plan.document;
  const file = readJsonFile(path, 'the document', readFile);

  if (file.digest !== sha256) {
    throw new Error(
      `the document ${path} has the digest ${file.digest}, and the plan names ${sha256}`,
    );
  }

  return planWrites(plan, parseBaseline(file.parse()));
};

// Checks a plan against the pull request and writes nothing. The digest in its answer names this
// exact plan file to a later publish.
export const previewPublish = (planPath: string, effects: PublishEffects): PreviewResult => {
  const file = readJsonFile(planPath, 'the plan', effects.readFile);
  const writes = loadWrites(parsePlan(file.parse()), effects.readFile);
  const preflight = checkPlan(writes, effects);

  if (preflight.outcome === 'stopped') {
    return preflight;
  }

  return {
    outcome: 'clear',
    url: writes.pullRequest.url,
    mode: writes.mode,
    writes: preflight.writes,
    digest: file.digest,
  };
};

// The plan file must have `digest`, which is the plan file that was previewed.
const loadPreviewedWrites = (
  planPath: string,
  digest: string,
  effects: PublishEffects,
): PlannedWrites => {
  const file = readJsonFile(planPath, 'the plan', effects.readFile);

  if (file.digest !== digest) {
    throw new Error(
      `the plan ${planPath} has the digest ${file.digest}, and the given digest is ${digest}; ` +
        'preview the plan again',
    );
  }

  return loadWrites(parsePlan(file.parse()), effects.readFile);
};

const sendPlannedWrites = (writes: PlannedWrites, effects: PublishEffects): PublishResult => {
  const preflight = checkPlan(writes, effects);

  if (preflight.outcome === 'stopped') {
    return preflight;
  }

  return sendWrites(preflight.writes, writes, preflight.live, effects);
};

// Publishes the plan file that has `digest`, which is the one that was previewed. The lock allows
// one publish per pull request among checkouts that share the same Git common folder. The steps
// around the lock throw, so their failures are defects.
export const publishFeedback: (
  planPath: string,
  digest: string,
  effects: PublishEffects,
) => Effect.Effect<PublishResult, PlatformError.PlatformError | PublishLockError, Lock> = Effect.fn(
  'publishFeedback',
)(function* (planPath: string, digest: string, effects: PublishEffects) {
  const writes = yield* Effect.sync(() => loadPreviewedWrites(planPath, digest, effects));
  const { id, url } = writes.pullRequest;
  const folder = yield* Effect.sync(() => findLockFolder(effects.runGit));
  const lock = yield* Lock;
  const outcome = yield* lock.take(folder, id);

  if (outcome.outcome === 'held') {
    const message = `process ${outcome.pid} already publishes feedback on ${url}`;

    return yield* new PublishLockError({ message });
  }

  return yield* Effect.sync(() => sendPlannedWrites(writes, effects));
}, Effect.scoped);
