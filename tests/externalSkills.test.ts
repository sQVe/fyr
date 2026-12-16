import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from 'vitest';

import { parseFrontmatter } from './skillFiles.ts';

const externalSkillsDirectory = fileURLToPath(new URL('../external-skills', import.meta.url));
const skillsDirectory = fileURLToPath(new URL('../skills', import.meta.url));

const listFolderNames = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

test('ships the OCR delegate skill, and each external skill has a named SKILL.md and a license', () => {
  const names = listFolderNames(externalSkillsDirectory);

  expect(names).toContain('open-code-review-delegate');

  for (const name of names) {
    const skill = readFileSync(join(externalSkillsDirectory, name, 'SKILL.md'), 'utf8');

    expect(parseFrontmatter(skill)?.name, name).toBe(name);
    expect(existsSync(join(externalSkillsDirectory, name, 'LICENSE')), name).toBe(true);
  }
});

test('gives no external skill the name of a fyr skill', () => {
  const fyrSkillNames = new Set(listFolderNames(skillsDirectory));
  const names = listFolderNames(externalSkillsDirectory);

  expect(names.filter((name) => fyrSkillNames.has(name))).toEqual([]);
});
