import type { RunGit } from '../../git.ts';
import { takeLock } from '../../lock.ts';
import type { LockFiles } from '../../lock.ts';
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
  files: LockFiles;
  sleep: (milliseconds: number) => void;
}

interface Stopped {
  outcome: 'stopped';
  problems: Problem[];
}

export type PreviewResult = ({ outcome: 'clear' } & Preview) | Stopped;

// `stopped` sent nothing. A publish that sent a write reports every write of the plan.
export type PublishResult = Stopped | SendResult;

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

// Publishes the plan file that has `digest`, which is the one that was previewed. The lock allows
// one publish per pull request among checkouts that share the same Git common folder.
export const publishFeedback = (
  planPath: string,
  digest: string,
  effects: PublishEffects,
): PublishResult => {
  const file = readJsonFile(planPath, 'the plan', effects.readFile);

  if (file.digest !== digest) {
    throw new Error(
      `the plan ${planPath} has the digest ${file.digest}, and the given digest is ${digest}; ` +
        'preview the plan again',
    );
  }

  const writes = loadWrites(parsePlan(file.parse()), effects.readFile);
  const { id, url } = writes.pullRequest;
  const lock = takeLock(findLockFolder(effects.runGit), id, effects.files);

  if (lock.outcome === 'held') {
    throw new Error(`process ${lock.pid} already publishes feedback on ${url}`);
  }

  try {
    const preflight = checkPlan(writes, effects);

    if (preflight.outcome === 'stopped') {
      return preflight;
    }

    return sendWrites(preflight.writes, writes, preflight.live, effects);
  } finally {
    lock.release();
  }
};
