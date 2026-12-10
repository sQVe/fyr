import type { PreviewResult, PublishResult } from './publish.ts';

// The last line of a publish names what acts next.
export const resultTags = [
  'previewed',
  'done',
  'drift',
  'refused',
  'failed-call',
  'unknown',
] as const;

export type ResultTag = (typeof resultTags)[number];

// A drift outweighs a refusal, because a new read gives a new plan anyway.
export const findResultTag = (
  result: PreviewResult<unknown> | PublishResult<unknown>,
): ResultTag => {
  if (result.outcome === 'clear') {
    return 'previewed';
  }

  if (result.outcome === 'stopped') {
    const hasDrift = result.problems.some((problem) => problem.kind === 'drift');

    return hasDrift ? 'drift' : 'refused';
  }

  return result.outcome === 'published' ? 'done' : result.stop;
};
