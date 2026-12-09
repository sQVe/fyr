import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { holdsMarker, placeBlock, renderBlock } from './agentsBlock.ts';
import type { Harness } from './harnesses.ts';
import { findPathKindProblem, isInside, resolveRealPath } from './paths.ts';
import { conflictAt, noChange } from './plan.ts';
import type { InstallAction, InstallConflict, PlanPart } from './plan.ts';
import { readUtf8Text } from './utf8.ts';

export const listRuleNames = (source: string): string[] => {
  return readdirSync(join(source, 'rules'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => entry.name)
    .toSorted();
};

const countLines = (text: string): number => text.split('\n').length;

const markerProblems = {
  missingMarker: 'missing a fyr start or end marker',
  repeatedMarker: 'repeated fyr start or end markers',
  reversedMarkers: 'the fyr end marker comes before the start marker',
};

const planBlockText = (
  path: string,
  destination: string,
  fileText: string | undefined,
  block: string,
): PlanPart => {
  const placement = placeBlock(fileText, block);

  if (placement.kind !== 'placed') {
    return conflictAt(path, markerProblems[placement.kind]);
  }

  if (placement.text === fileText) {
    return noChange;
  }

  const previousLineCount =
    placement.previousBlock === undefined ? undefined : countLines(placement.previousBlock);

  const action: InstallAction = {
    kind: 'writeBlock',
    path,
    destination,
    text: placement.text,
    previousText: fileText,
    previousLineCount,
    lineCount: countLines(block),
  };

  return { actions: [action], conflicts: [] };
};

const planBlock = (path: string, block: string, source: string): PlanPart => {
  const problem = findPathKindProblem(path, 'file');

  if (problem !== undefined) {
    return conflictAt(path, problem);
  }

  const destination = resolveRealPath(path);

  if (isInside(destination, source)) {
    return conflictAt(path, `a link into the fyr source at ${destination}`);
  }

  if (!existsSync(path)) {
    return planBlockText(path, destination, undefined, block);
  }

  const fileText = readUtf8Text(destination);

  if (fileText === undefined) {
    return conflictAt(path, 'not valid UTF-8, so fyr cannot keep its other text byte for byte');
  }

  return planBlockText(path, destination, fileText, block);
};

const dedupeByRealPath = (paths: string[]): string[] => {
  const byRealPath = new Map<string, string>();

  for (const path of paths) {
    const realPath = resolveRealPath(path);

    if (!byRealPath.has(realPath)) {
      byRealPath.set(realPath, path);
    }
  }

  return [...byRealPath.values()];
};

export const listRuleBlockFiles = (installed: Harness[]): string[] => {
  const paths = installed.flatMap((harness) =>
    harness.rules.kind === 'block' ? [harness.rules.file] : [],
  );

  return dedupeByRealPath(paths);
};

export const planRuleBlocks = (files: string[], source: string): PlanPart => {
  if (files.length === 0) {
    return noChange;
  }

  const names = listRuleNames(source);
  const ruleTexts: string[] = [];
  const ruleConflicts: InstallConflict[] = [];

  for (const name of names) {
    const path = join(source, 'rules', name);
    const text = readUtf8Text(path);

    if (text === undefined) {
      ruleConflicts.push({
        path,
        reason: 'not valid UTF-8, so fyr cannot copy it into the rules block',
      });

      continue;
    }

    if (holdsMarker(text)) {
      ruleConflicts.push({ path, reason: 'holds a fyr marker, which would break the block' });
    }

    ruleTexts.push(text);
  }

  const block = renderBlock(ruleTexts);
  const plans = files.map((file) => planBlock(file, block, source));
  const allRulesRead = ruleTexts.length === names.length;
  const actions = allRulesRead ? plans.flatMap((plan) => plan.actions) : [];
  const conflicts = plans.flatMap((plan) => plan.conflicts);

  return { actions, conflicts: [...conflicts, ...ruleConflicts] };
};
