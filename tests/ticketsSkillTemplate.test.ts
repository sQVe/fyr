import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, test } from 'vitest';

const skillPath = fileURLToPath(new URL('../skills/tickets/SKILL.md', import.meta.url));

const createRule =
  'On a create, pass `--no-use-default-template` and never `--template`, so only the drafted fields land.';

test('the tickets skill keeps Linear templates off a create', () => {
  const skill = readFileSync(skillPath, 'utf8').replaceAll(/\s+/gu, ' ');
  const templateFlags = skill.match(/--template\b/gu);

  expect(skill).toContain(createRule);
  expect(templateFlags).toEqual(['--template']);
});
