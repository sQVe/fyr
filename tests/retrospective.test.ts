import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

test('saved task logs route to retrospective before code review', () => {
  const workflow = readFileSync(new URL('../rules/workflow.md', import.meta.url), 'utf8');
  const beforeReview = workflow.split('`review`')[0];

  expect(beforeReview).toMatch(/saved task logs.*\| `retrospective`/u);
});

const readSkill = () => {
  const skill = new URL('../skills/retrospective/SKILL.md', import.meta.url);

  return readFileSync(skill, 'utf8').replaceAll(/\s+/gu, ' ');
};

test('recurrence needs evidence from distinct tasks', () => {
  expect(readSkill()).toContain('cite the same mistake in at least two distinct tasks');
});

test('missing logs cannot establish a clean run', () => {
  expect(readSkill()).toContain('Missing evidence never means a task went well');
});

test('missing historical rules limit claims', () => {
  expect(readSkill()).toContain(
    'If a rule is unavailable, report the gap and drop claims that depend on it',
  );
});

test('truncation preserves a proven mistake', () => {
  expect(readSkill()).toContain('Keep a proven mistake even when its effect is unknown');
});
