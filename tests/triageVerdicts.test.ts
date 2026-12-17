import { expect, test } from 'vitest';

import { readInstructions } from './readInstructions.ts';

const triage = () => readInstructions('triage/SKILL.md');

test('triage saves a ticketed finding as a follow-up, filed or not', () => {
  expect(triage()).toMatch(/for Ticketed, with `not filed` as the ID when\s+it was not filed/u);
  expect(triage()).toMatch(/`blocked` when any point is\s+Blocked, else `fixed`/u);
});

test('triage keeps a finding it cannot file a ticket for as Ticketed', () => {
  expect(triage()).toMatch(/cannot be filed.*?A Ticketed finding\s+stays Ticketed/su);
});

test('triage never fixes a low finding without the tag', () => {
  expect(triage()).toContain('**A low finding without the tag:** never fix it.');
  expect(triage()).not.toMatch(/beside a fix of a medium/u);
  expect(triage()).not.toMatch(/revert the low fixes/u);
});

test('triage calls a medium or high finding not worth changing only by a repository rule', () => {
  expect(triage()).toMatch(
    /a repository rule says to keep the code, or the\s+finding is low and its fix costs more/u,
  );
});

test('triage rates a finding with no rating before it judges it', () => {
  expect(triage()).toMatch(/Rate a finding with no rating, such as a\s+point from a reviewer/u);
  expect(triage()).not.toMatch(/no rating counts as a medium/u);
});

test('triage notes why a ticket was not filed and keeps a Blocked finding blocked', () => {
  expect(triage()).toMatch(/Note "not filed" with the reason/u);
  expect(triage()).toMatch(/a Blocked one stays Blocked/u);
  expect(triage()).toMatch(/team, project, parent or label, do not ask/u);
});

test('triage keeps the fix commit of a split finding with a Fixed point', () => {
  expect(triage()).toMatch(
    /else `fixed` with its last fix commit when any\s+is Fixed.*?else `follow-up` when any is Ticketed/su,
  );
});

test('full-send does not stop on a Ticketed finding, filed or not', () => {
  expect(readInstructions('full-send/SKILL.md')).toMatch(
    /A Ticketed finding is no blocker, also when its ticket\s+was not filed, and a refused write of\s+that\s+ticket does not count/u,
  );
});
