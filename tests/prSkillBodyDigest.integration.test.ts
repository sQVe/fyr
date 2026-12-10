import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from 'vitest';

import { sha256Of } from '../src/core/digest.ts';
import { makeTemporaryFolder } from './temporaryFolders.ts';

const skillPath = fileURLToPath(new URL('../skills/pr/SKILL.md', import.meta.url));

const digestCommandPattern = /`(jq [^`]+)`/u;

// The command that the pr skill gives for `bodySha256`, over the file of its one read of the PR.
const readDigestCommand = (): string => {
  const command = digestCommandPattern.exec(readFileSync(skillPath, 'utf8'))?.[1] ?? '';

  return command.replaceAll(/\s+/gu, ' ');
};

test.each([
  'Reads the thing.',
  'Reads the thing.\n',
  'Läser saken.\r\n\r\nA "quoted" \\n stays.\r\n',
])('the pr skill gives the digest that fyr pr publish compares for the body %j', (body) => {
  const file = join(makeTemporaryFolder('fyr-body-'), 'pr.json');
  const pullRequest = { title: 'feat: read', body, baseRefName: 'main', isDraft: true };

  writeFileSync(file, `${JSON.stringify(pullRequest)}\n`);

  const command = readDigestCommand().replace('<pr-file>', file);
  const result = spawnSync('sh', ['-c', command], { encoding: 'utf8' });

  expect(result.stdout).toBe(`${sha256Of(body)}  -\n`);
});
