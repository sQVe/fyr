import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, test } from 'vitest';

const skillPath = fileURLToPath(new URL('../skills/tickets/SKILL.md', import.meta.url));

const createRule =
  'On a create, pass `--no-use-default-template` and never `--template`, so only the drafted fields land.';

const collapseWhitespace = (text: string) => text.replaceAll(/\s+/gu, ' ');

const readWriteStep = (skill: string) => {
  const writeStep = /^\d+\. Make the writes\b.*?(?=^\d+\. )/msu.exec(skill)?.[0] ?? '';

  return collapseWhitespace(writeStep);
};

test('the tickets skill keeps Linear templates off a create', () => {
  const skill = readFileSync(skillPath, 'utf8');
  const writeStep = readWriteStep(skill);
  const writeStepTemplateWords = writeStep.match(/template/giu);
  const defaultTemplateFlags = skill.match(/--no-use-default-template\b/gu);
  const templateFlags = skill.match(/--template\b/gu);

  expect(writeStep).toContain(createRule);
  expect(writeStepTemplateWords).toEqual(['template', 'template']);
  expect(defaultTemplateFlags).toEqual(['--no-use-default-template']);
  expect(templateFlags).toEqual(['--template']);
});
