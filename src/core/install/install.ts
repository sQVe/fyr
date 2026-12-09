import { discoverHarnesses } from './harnesses.ts';
import type { InstallPaths } from './harnesses.ts';
import { planCommandLink, planHarnessLinks } from './links.ts';
import { combinePlanParts } from './plan.ts';
import type { InstallPlan } from './plan.ts';
import { listRuleBlockFiles, planRuleBlocks } from './rules.ts';

export { applyInstall } from './apply.ts';
export type { InstallPaths } from './harnesses.ts';
export { listPackageProblems } from './packages.ts';
export type { InstallPlan } from './plan.ts';
export { describePlan } from './planOutput.ts';

export const planInstall = (paths: InstallPaths): InstallPlan => {
  const { installed, skipped, conflicts } = discoverHarnesses(paths);

  // Instruction path resolution errors take precedence over link folder errors.
  const blockFiles = listRuleBlockFiles(installed);

  const plan = combinePlanParts([
    { actions: [], conflicts },
    planHarnessLinks(installed, paths.source),
    planRuleBlocks(blockFiles, paths.source),
    planCommandLink(paths.home, paths.source),
  ]);

  return { ...plan, skipped };
};
