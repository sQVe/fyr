import { isInside } from './paths.ts';
import type { InstallAction, InstallPlan } from './plan.ts';

const shortenPath = (path: string, home: string): string => {
  return isInside(path, home) ? `~${path.slice(home.length)}` : path;
};

const describeAction = (action: InstallAction, home: string): string => {
  const path = shortenPath(action.path, home);

  if (action.kind === 'remove') {
    return `remove ${path}`;
  }

  if (action.kind !== 'writeBlock') {
    return `${action.kind} ${path} to ${action.target}`;
  }

  return action.previousLineCount === undefined
    ? `add block to ${path} (${action.lineCount} lines)`
    : `update block in ${path} (from ${action.previousLineCount} to ${action.lineCount} lines)`;
};

export const describePlan = (plan: InstallPlan, home: string): string => {
  const lines = [
    ...plan.skipped.map(
      (skipped) => `Skip ${skipped.harness}: ${shortenPath(skipped.folder, home)} does not exist`,
    ),
    ...plan.actions.map((action) => describeAction(action, home)),
    ...plan.conflicts.map(
      (conflict) => `conflict ${shortenPath(conflict.path, home)}: ${conflict.reason}`,
    ),
  ];

  return lines.map((line) => `${line}\n`).join('');
};
