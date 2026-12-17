import { Effect } from 'effect';

import { Git } from '../git.ts';
import type { GitCommandError } from '../git.ts';
import type { Finding } from './record.ts';
import { quote, refuseAny } from './refusal.ts';
import type { ReviewRefusal, ReviewRefusedError } from './refusal.ts';

// A line, a range of lines, or a line and a column, after the path of a place.
const positionSuffix = /^\d+(?:[-:]\d+)?$/u;

// A file name can end like a line number, so a place can name a file at each colon that a position
// follows.
const listReadings = (place: string): string[] => {
  const readings = [place];

  let index = place.indexOf(':');

  while (index !== -1) {
    if (positionSuffix.test(place.slice(index + 1))) {
      readings.push(place.slice(0, index));
    }

    index = place.indexOf(':', index + 1);
  }

  return readings;
};

// Runs a git command that ends each path it prints with a NUL.
const readPaths = Effect.fn('readPaths')(function* (gitArguments: readonly string[]) {
  const git = yield* Git;
  const output = yield* git.run(gitArguments);
  const paths = output.split('\0').filter((path) => path !== '');

  return new Set(paths);
});

// A file that the range added did not exist before the change, so no finding in it did either. The
// place must name a file of the head as git spells it, so that no other spelling of an added file
// passes.
export const checkOrigins = Effect.fn('checkOrigins')(function* (
  findings: readonly Finding[],
  { base, head }: { base: string; head: string },
): Effect.fn.Return<void, ReviewRefusedError | GitCommandError, Git> {
  const existing = findings.filter(
    (finding) => finding.status === 'confirmed' && finding.origin === 'existing',
  );

  if (existing.length === 0) {
    return;
  }

  const files = yield* readPaths(['ls-tree', '-r', '-z', '--name-only', '--full-tree', head]);

  const added = yield* readPaths([
    'diff',
    '--name-only',
    '--diff-filter=A',
    '--find-renames',
    '--no-relative',
    '-z',
    base,
    head,
  ]);

  const refusals: ReviewRefusal[] = [];

  for (const { id, place } of existing) {
    const paths = listReadings(place).filter((path) => files.has(path));

    if (paths.length === 0) {
      const message = `finding ${quote(id)} has the place ${quote(place)}, which names no file of ${head}; write the path from the repository root`;

      refusals.push({ tag: 'unknown-place', message });
    }

    if (paths.some((path) => added.has(path))) {
      const message = `finding ${quote(id)} has the origin existing, but the range added ${quote(place)}`;

      refusals.push({ tag: 'existing-in-added-file', message });
    }
  }

  yield* refuseAny(refusals);
});
