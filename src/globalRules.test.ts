import { existsSync, readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import {
  buildGlobalRules,
  readStommeVersion,
  renderGlobalRule,
  stommeFolder,
} from './globalRules.ts';

const codingRulePath = new URL('../rules/coding.md', import.meta.url).pathname;
const typescriptRulePath = new URL('../rules/typescript.md', import.meta.url).pathname;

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
    expect(readStommeVersion('schema = 1\nversion = "0.2.14"\nagents = "abc"\n')).toBe('0.2.14');
  });

  test('reads only the version key, with or without a trailing comment', () => {
    const record = 'tool_version = "9.9.9"\nversion = "0.2.14" # pinned\n';

    expect(readStommeVersion(record)).toBe('0.2.14');
  });

  test('rejects a sync record without a version', () => {
    expect(() => readStommeVersion('schema = 1\n')).toThrow(
      'The stomme sync record names no version',
    );
  });
});

const readCommitted = (path: string): string | undefined => {
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
};

describe('buildGlobalRules', () => {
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
