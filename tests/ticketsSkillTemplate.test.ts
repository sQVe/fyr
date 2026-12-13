import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, test } from 'vitest';

const skillPath = fileURLToPath(new URL('../skills/tickets/SKILL.md', import.meta.url));

const readSkill = () => readFileSync(skillPath, 'utf8').replaceAll(/\s+/gu, ' ');

test('the tickets skill passes --no-use-default-template on every create', () => {
  const createRule = /On a create, [^.]*\./u.exec(readSkill())?.[0];

  expect(createRule).toContain('pass `--no-use-default-template`');
});

test('the tickets skill never allows --template', () => {
  const templateMentions = readSkill().match(/\S+ `--template\b[^`]*`/gu);

  expect(templateMentions).toEqual(['never `--template`']);
});
