import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from 'vitest';

import { alwaysOnFrontmatter } from '../src/core/install/agentsBlock.ts';
import { listRuleNames } from '../src/core/install/rules.ts';

const source = fileURLToPath(new URL('..', import.meta.url));

test('starts every rule file with always-on frontmatter', () => {
  const ruleNames = listRuleNames(source);

  const namesWithoutFrontmatter = ruleNames.filter((name) => {
    const text = readFileSync(join(source, 'rules', name), 'utf8');

    return !alwaysOnFrontmatter.test(text);
  });

  expect(ruleNames).not.toEqual([]);
  expect(namesWithoutFrontmatter).toEqual([]);
});
