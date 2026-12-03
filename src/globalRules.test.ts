import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  buildGlobalRules,
  readStommeVersion,
  renderGlobalRule,
  stommeFolder,
} from './globalRules.ts';

const codingRulePath = fileURLToPath(new URL('../rules/coding.md', import.meta.url));
const typescriptRulePath = fileURLToPath(new URL('../rules/typescript.md', import.meta.url));

describe('renderGlobalRule', () => {
  test('points relative links at the pinned stomme release', () => {
    const rule = renderGlobalRule(
      'Follow [ADR 0005](../../shared/adr/0005-results.md#parse) and [ADR 0007](./notes.md).\n',
      'languages/typescript/guide.md',
      '0.2.14',
    );

    expect(rule).toContain(
      '[ADR 0005](https://github.com/sQVe/stomme/blob/v0.2.14/foundation/shared/adr/0005-results.md#parse)',
    );

    expect(rule).toContain(
      '[ADR 0007](https://github.com/sQVe/stomme/blob/v0.2.14/foundation/languages/typescript/notes.md)',
    );
  });

  test('keeps absolute links and anchors', () => {
    const text = 'See [a](https://example.com/x.md), [b](#types) and [c](/root.md).\n';

    expect(renderGlobalRule(text, 'shared/coding.md', '0.2.14')).toContain(text);
  });

  test('states the stomme version and that repository rules win', () => {
    const rule = renderGlobalRule('# Coding guide\n\nBody.\n', 'shared/coding.md', '0.2.14');

    expect(rule).toMatch(/^<!-- Generated from stomme v0\.2\.14 /);
    expect(rule).toContain("A repository's own rules, including its stomme block, win");
    expect(rule).toMatch(/\n\n# Coding guide\n\nBody\.\n$/);
  });
});

describe('readStommeVersion', () => {
  test('reads the release from the sync record', () => {
    expect(readStommeVersion('schema = 1\nversion = "0.2.14"\nagents = "abc"\n', 'record')).toBe(
      '0.2.14',
    );
  });

  test('reads only the version key, with or without a trailing comment', () => {
    const record = 'tool_version = "9.9.9"\nversion = "0.2.14" # pinned\n';

    expect(readStommeVersion(record, 'record')).toBe('0.2.14');
  });

  test('rejects a sync record without a version', () => {
    expect(() => readStommeVersion('schema = 1\n', '/repo/docs/stomme/.sync-record.toml')).toThrow(
      '/repo/docs/stomme/.sync-record.toml names no stomme version',
    );
  });
});

const readCommitted = (path: string): string | undefined => {
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
};

describe('buildGlobalRules', () => {
  test('names a missing synced file and how to restore it', () => {
    const folder = mkdtempSync(join(tmpdir(), 'fyr-rules-'));
    const recordPath = join(folder, '.sync-record.toml');

    expect(() => buildGlobalRules(folder)).toThrow(
      `${recordPath} cannot be read. Run \`stomme sync\` to restore the synced guides.`,
    );
  });

  test('matches the committed rule files', () => {
    const rules = buildGlobalRules(stommeFolder);

    expect(rules.map((rule) => rule.path)).toEqual([codingRulePath, typescriptRulePath]);

    for (const rule of rules) {
      expect(readCommitted(rule.path), `${rule.path} is stale. Run pnpm run rules:sync.`).toBe(
        rule.text,
      );
    }
  });
});

describe('buildGlobalRules in a checkout whose path has a space', () => {
  test('reads the guides and names real rule paths', async () => {
    const checkout = mkdtempSync(join(tmpdir(), 'fyr work repo '));
    const guides = join(checkout, 'docs', 'stomme');

    mkdirSync(join(checkout, 'src'));
    mkdirSync(join(guides, 'shared'), { recursive: true });
    mkdirSync(join(guides, 'languages', 'typescript'), { recursive: true });
    writeFileSync(join(guides, '.sync-record.toml'), 'version = "0.2.14"\n');
    writeFileSync(join(guides, 'shared', 'coding.md'), '# Coding guide\n');
    writeFileSync(join(guides, 'languages', 'typescript', 'guide.md'), '# TypeScript guide\n');

    copyFileSync(
      new URL('globalRules.ts', import.meta.url),
      join(checkout, 'src', 'globalRules.ts'),
    );

    const copy = (await import(pathToFileURL(join(checkout, 'src', 'globalRules.ts')).href)) as {
      buildGlobalRules: typeof buildGlobalRules;
      stommeFolder: string;
    };

    const paths = copy.buildGlobalRules(copy.stommeFolder).map((rule) => rule.path);

    expect(paths).toEqual([
      join(checkout, 'rules', 'coding.md'),
      join(checkout, 'rules', 'typescript.md'),
    ]);
  });
});
