import type { PreviewResult } from './publish.ts';
import type { SendResult } from './send.ts';
import type { StopProblem } from './targets.ts';

// The last line of a publish names what acts next.
export const resultTags = [
  'previewed',
  'done',
  'drift',
  'refused',
  'needs-approval',
  'failed-call',
  'unknown',
] as const;

export type ResultTag = (typeof resultTags)[number];

const findStopTag = (problems: StopProblem[]): ResultTag => {
  const has = (kind: StopProblem['kind']): boolean =>
    problems.some((problem) => problem.kind === kind);

  if (has('drift')) {
    return 'drift';
  }

  // Fixing a refusal would still leave the plan waiting for approval.
  return has('needs-approval') ? 'needs-approval' : 'refused';
};

// A drift outweighs a refusal, because a new read gives a new plan anyway.
export const findResultTag = (result: PreviewResult<unknown> | SendResult<unknown>): ResultTag => {
  if (result.outcome === 'clear') {
    return 'previewed';
  }

  if (result.outcome === 'stopped') {
    return findStopTag(result.problems);
  }

  return result.outcome === 'published' ? 'done' : result.stop;
};
