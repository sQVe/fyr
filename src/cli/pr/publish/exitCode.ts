import type { ResultTag } from '../../../core/publish/publish.ts';

// The CLI adds the tag of a call it could not run to the tags that publish decides.
export type PublishTag = ResultTag | 'could-not-run';

// 0: nobody, the step is done. 1: the agent, by the tag. 2: the agent fixes the call, or the
// command could not run. 5: the owner, because a write's outcome is unknown.
const exitCodes: Record<PublishTag, number> = {
  previewed: 0,
  done: 0,
  drift: 1,
  refused: 1,
  'needs-approval': 1,
  'failed-call': 1,
  unknown: 5,
  'could-not-run': 2,
};

export const findExitCode = (tag: PublishTag): number => exitCodes[tag];
