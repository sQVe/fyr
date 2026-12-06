import type { RunGit } from '../../git.ts';
import type { RunGh } from '../gh/gh.ts';
import { takeLock } from '../lock.ts';
import type { LockFiles } from '../lock.ts';
import { parseBaseline } from './feedbackBaseline.ts';
import { findLockFolder } from './feedbackGit.ts';
import { readJsonFile } from './feedbackJson.ts';
import type { ReadFile } from './feedbackJson.ts';
import { parsePlan } from './feedbackPlan.ts';
import type { PublishPlan } from './feedbackPlan.ts';
import { checkPlan } from './feedbackPreflight.ts';
import type { Problem } from './feedbackPreflight.ts';
import type { Preview } from './feedbackPreview.ts';
import { planWrites } from './feedbackWrites.ts';
import type { PlannedWrites } from './feedbackWrites.ts';

export interface PublishEffects {
  runGh: RunGh;
  runGit: RunGit;
  readFile: ReadFile;
  files: LockFiles;
}

interface Stopped {
  outcome: 'stopped';
  problems: Problem[];
}

export type PreviewResult = ({ outcome: 'clear' } & Preview) | Stopped;

// The plan names the digest of the document it was judged from. A document that changed since is
// another baseline, so the plan no longer says what was judged.
const loadWrites = (plan: PublishPlan, readFile: ReadFile): PlannedWrites => {
  const { path, sha256 } = plan.document;
  const file = readJsonFile(path, 'the document', readFile);
  const value = file.parse();

  if (file.digest !== sha256) {
    throw new Error(
      `the document ${path} has the digest ${file.digest}, and the plan names ${sha256}`,
    );
  }

  return planWrites(plan, parseBaseline(value));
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

// Publishes the plan file that has `digest`, which is the one that was previewed. One publish at a
// time may run on a pull request, so each check of a target is still true when its write goes out.
export const publishFeedback = (
  planPath: string,
  digest: string,
  effects: PublishEffects,
): Stopped => {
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

    throw new Error(
      'this version of fyr checks a plan and cannot send its writes yet; it sent nothing',
    );
  } finally {
    lock.release();
  }
};
