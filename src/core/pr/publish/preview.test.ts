import { describe, expect, test } from 'vitest';

import { asRead, headPullRequestOf, publishPlanOf } from '../../../../tests/publishWorld.ts';
import { describePreview, describeReports } from './preview.ts';
import { planPullRequestWrites } from './writes.ts';

describe('the preview of an edit', () => {
  const read = headPullRequestOf();

  test.each<[string, { title?: string; body?: string }, string[]]>([
    ['the title', { title: 'feat: read all' }, ['title #30', '  Title: feat: read all']],
    ['the body', { body: 'New body.' }, ['body #30', '  Body:', '    New body.']],
    ['an emptied body', { body: '' }, ['body #30', '  Body:', '    ']],
    [
      'both',
      { title: 'feat: read all', body: 'New body.' },
      ['title body #30', '  Title: feat: read all', '  Body:', '    New body.'],
    ],
  ])('names and shows only what changes, as for %s', (_part, changes, [header, ...content]) => {
    const plan = publishPlanOf({ pullRequest: asRead(read), ...changes });
    const writes = planPullRequestWrites(plan, 'sQVe', read);

    const text = describePreview({ url: read.url, notes: [], writes, digest: 'd' });

    expect(text).toBe(
      [`Pull request: ${read.url}`, `Edit: planned ${header}`, ...content, 'Digest: d', ''].join(
        '\n',
      ),
    );
  });

  test('prints preview notes right after the pull request line when present', () => {
    const text = describePreview({
      url: read.url,
      notes: ['Verification file: .github/workflows/ci.yml', 'Verification file: stomme.toml'],
      writes: [],
      digest: 'd',
    });

    expect(text).toBe(
      [
        `Pull request: ${read.url}`,
        'Verification file: .github/workflows/ci.yml',
        'Verification file: stomme.toml',
        'Digest: d',
        '',
      ].join('\n'),
    );
  });

  test('prints report notes after the pull request URL when published', () => {
    const text = describeReports({
      outcome: 'published',
      reports: [],
      url: read.url,
      notes: ['Verification file: stomme.toml'],
    });

    expect(text).toBe(
      [`Pull request: ${read.url}`, 'Verification file: stomme.toml', ''].join('\n'),
    );
  });

  test('prints no pull request line when the publish found no URL', () => {
    const text = describeReports({
      outcome: 'published',
      reports: [],
      url: undefined,
      notes: ['Verification file: stomme.toml'],
    });

    expect(text).toBe('Verification file: stomme.toml\n');
  });
});
