import type { PreviewResult, PublishResult } from './publish.ts';

// The last line of a publish names what acts next. The exit code says who acts.
export type ResultTag =
  | 'previewed'
  | 'done'
  | 'drift'
  | 'refused'
  | 'failed-call'
  | 'unknown'
  | 'could-not-run';

// 0: nobody, the step is done. 1: the agent, by the tag. 2: the agent fixes the call, or the
// command could not run. 5: the owner, because a write's outcome is unknown.
const exitCodes: Record<ResultTag, number> = {
  previewed: 0,
  done: 0,
  drift: 1,
  refused: 1,
  'failed-call': 1,
  unknown: 5,
  'could-not-run': 2,
};

// A write that may have landed outweighs what stopped the run, because a second run could send it
// twice. A drift outweighs a refusal, because a new read gives a new plan anyway.
export const findResultTag = (result: PreviewResult | PublishResult): ResultTag => {
  if (result.outcome === 'clear') {
    return 'previewed';
  }

  if (result.outcome === 'stopped') {
    const hasDrift = result.problems.some((problem) => problem.kind === 'drift');

    return hasDrift ? 'drift' : 'refused';
  }

  if (result.reports.some(({ outcome }) => outcome === 'unknown')) {
    return 'unknown';
  }

  return result.outcome === 'published' ? 'done' : result.stop;
};

export const findExitCode = (tag: ResultTag): number => exitCodes[tag];
