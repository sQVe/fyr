import { basename, dirname } from 'node:path';

import { Effect, FileSystem, Predicate } from 'effect';
import type { PlatformError } from 'effect';

import { refuse } from './refusal.ts';
import type { ReviewRefusedError } from './refusal.ts';
import { isReportName } from './store.ts';

const isNotFound = (error: PlatformError.PlatformError): boolean =>
  Predicate.isTagged(error.reason, 'NotFound');

const findRealPath = Effect.fn('findRealPath')(function* (
  path: string,
): Effect.fn.Return<string | undefined, PlatformError.PlatformError, FileSystem.FileSystem> {
  const fileSystem = yield* FileSystem.FileSystem;

  return yield* fileSystem.realPath(path).pipe(Effect.catchIf(isNotFound, () => Effect.undefined));
});

// The name of `report`, which must be a Markdown file in `folder`. Real paths are compared, so a
// link to a file elsewhere is outside the folder.
export const findReportName = Effect.fn('findReportName')(function* (
  folder: string,
  report: string,
): Effect.fn.Return<
  string,
  ReviewRefusedError | PlatformError.PlatformError,
  FileSystem.FileSystem
> {
  const realReport = yield* findRealPath(report);

  if (realReport === undefined) {
    return yield* refuse({
      tag: 'missing-report',
      message: `the report ${report} does not exist`,
    });
  }

  const realFolder = yield* findRealPath(folder);

  if (realFolder !== dirname(realReport)) {
    return yield* refuse({
      tag: 'report-outside-reviews',
      message: `the report ${report} is not in ${folder}`,
    });
  }

  const name = basename(realReport);

  if (!isReportName(name)) {
    return yield* refuse({
      tag: 'report-not-markdown',
      message: `the report ${report} is not a Markdown file; its name must end in .md`,
    });
  }

  return name;
});
