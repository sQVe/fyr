import { describe, expect, test } from 'vitest';

import { asRead, headPullRequestOf, publishPlanOf } from '../../../../tests/publishWorld.ts';
import { describePreview } from './preview.ts';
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

    const text = describePreview({ url: read.url, writes, digest: 'd' });

    expect(text).toBe(
      [`Pull request: ${read.url}`, `Edit: planned ${header}`, ...content, 'Digest: d', ''].join(
        '\n',
      ),
    );
  });
});
