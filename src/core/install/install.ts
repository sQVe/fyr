import { discoverHarnesses } from './harnesses.ts';
import type { InstallPaths } from './harnesses.ts';
import { planCommandLink, planHarnessLinks } from './links.ts';
import type { InstallPlan } from './plan.ts';
import { listRuleBlockFiles, planRuleBlocks } from './rules.ts';

export { applyInstall } from './apply.ts';
export type { InstallPaths } from './harnesses.ts';
export { listPackageProblems } from './packages.ts';
export type { InstallPlan } from './plan.ts';
export { describePlan } from './planOutput.ts';

export const planInstall = (paths: InstallPaths): InstallPlan => {
  const { installed, skipped, conflicts } = discoverHarnesses(paths);
  const blockFiles = listRuleBlockFiles(installed);

  const parts = [
    planHarnessLinks(installed, paths.source),
    planRuleBlocks(blockFiles, paths.source),
    planCommandLink(paths.home, paths.source),
  ];

  return {
    actions: parts.flatMap((part) => part.actions),
    conflicts: [...conflicts, ...parts.flatMap((part) => part.conflicts)],
    skipped,
  };
};
