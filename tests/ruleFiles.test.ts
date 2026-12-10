import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { Effect } from 'effect';
import { expect, test } from 'vitest';

import { listRuleNames } from '../src/core/install/rules.ts';

const source = fileURLToPath(new URL('..', import.meta.url));

// Antigravity loads a file from its rules folder only with this header. The test keeps its own copy,
// so a change to the installer's header match cannot loosen this check too.
const requiredFrontmatter = /^---\r?\ntrigger: always_on\r?\n---\r?\n/;

test('starts every rule file with always-on frontmatter', async () => {
  const readRuleNames = listRuleNames(source).pipe(Effect.provide(NodeFileSystem.layer));
  const ruleNames = await Effect.runPromise(readRuleNames);

  const namesWithoutFrontmatter = ruleNames.filter((name) => {
    const text = readFileSync(join(source, 'rules', name), 'utf8');

    return !requiredFrontmatter.test(text);
  });

  expect(ruleNames).not.toEqual([]);
  expect(namesWithoutFrontmatter).toEqual([]);
});
