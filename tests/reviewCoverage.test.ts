import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

const readSkill = (name: string) => {
  const path = new URL(`../skills/${name}/SKILL.md`, import.meta.url);

  return readFileSync(path, 'utf8').replaceAll(/\s+/gu, ' ');
};

test('pr requires a record before a complete review report can cover the range', () => {
  expect(readSkill('pr')).toMatch(
    /JSON records cover the range only when `fyr review status --base <merge-base> --head <head>`/u,
  );
});

test('review reviews the whole range when the previous report has no record', () => {
  expect(readSkill('review')).toMatch(/Review the whole range [^.]*has no JSON record/u);
});
