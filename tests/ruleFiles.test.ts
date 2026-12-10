import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from 'vitest';

const rulesFolder = fileURLToPath(new URL('../rules/', import.meta.url));

// Antigravity loads a file from its rules folder only with this frontmatter.
const alwaysOnFrontmatter = '---\ntrigger: always_on\n---\n\n';

test('starts every rule file with always-on frontmatter', () => {
  const ruleNames = readdirSync(rulesFolder).filter((name) => name.endsWith('.md'));

  const namesWithoutFrontmatter = ruleNames.filter((name) => {
    const text = readFileSync(join(rulesFolder, name), 'utf8');

    return !text.startsWith(alwaysOnFrontmatter);
  });

  expect(ruleNames).not.toEqual([]);
  expect(namesWithoutFrontmatter).toEqual([]);
});
