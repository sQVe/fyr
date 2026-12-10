import { Effect } from 'effect';
import type { FileSystem, PlatformError } from 'effect';

import { discoverHarnesses } from './harnesses.ts';
import type { InstallPaths } from './harnesses.ts';
import { planCommandLink, planHarnessLinks } from './links.ts';
import { combinePlanParts } from './plan.ts';
import type { InstallPlan } from './plan.ts';
import { listRuleBlockFiles, planRuleBlocks } from './rules.ts';

export { applyInstall } from './apply.ts';
export type { InstallPaths } from './harnesses.ts';
export { listPackageProblems } from './packages.ts';
export { InstallError } from './plan.ts';
export type { InstallPlan } from './plan.ts';
export { describePlan } from './planOutput.ts';

export const planInstall = Effect.fn('planInstall')(function* (
  paths: InstallPaths,
): Effect.fn.Return<InstallPlan, PlatformError.PlatformError, FileSystem.FileSystem> {
  const { installed, skipped, conflicts } = yield* discoverHarnesses(paths);

  // Instruction path resolution errors take precedence over link folder errors.
  const blockFiles = yield* listRuleBlockFiles(installed);
  const harnessLinks = yield* planHarnessLinks(installed, paths.source);
  const ruleBlocks = yield* planRuleBlocks(blockFiles, paths.source);
  const commandLink = yield* planCommandLink(paths.home, paths.source);

  const plan = combinePlanParts([
    { actions: [], conflicts },
    harnessLinks,
    ruleBlocks,
    commandLink,
  ]);

  return { ...plan, skipped };
});
