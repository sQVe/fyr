import { basename, dirname } from 'node:path';

import { Effect, FileSystem } from 'effect';
import type { PlatformError } from 'effect';

import { commitIdSource } from '../git.ts';
import { isNotFound } from '../platformError.ts';
import { isReportName } from './record.ts';
import { quote, refuse } from './refusal.ts';
import type { ReviewRefusedError } from './refusal.ts';

const findRealPath = Effect.fn('findRealPath')(function* (
  path: string,
): Effect.fn.Return<string | undefined, PlatformError.PlatformError, FileSystem.FileSystem> {
  const fileSystem = yield* FileSystem.FileSystem;

  return yield* fileSystem.realPath(path).pipe(Effect.catchIf(isNotFound, () => Effect.undefined));
});

// The name of `report`, which must be a Markdown file in `folder`, not a folder of that name. Real paths are compared, so a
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
      message: `the report ${quote(report)} does not exist`,
    });
  }

  const realFolder = yield* findRealPath(folder);

  if (realFolder !== dirname(realReport)) {
    return yield* refuse({
      tag: 'report-outside-reviews',
      message: `the report ${quote(report)} is not in ${quote(folder)}`,
    });
  }

  const name = basename(realReport);

  if (!isReportName(name)) {
    return yield* refuse({
      tag: 'report-not-markdown',
      message: `the report ${quote(report)} is not a Markdown file; its name must end in .md`,
    });
  }

  const fileSystem = yield* FileSystem.FileSystem;
  const { type } = yield* fileSystem.stat(realReport);

  if (type !== 'File') {
    return yield* refuse({
      tag: 'report-not-file',
      message: `the report ${quote(report)} is not a file`,
    });
  }

  return name;
});

// A range round names its report `<base>..<head>.md` with full commit IDs, with `-dirty` for
// uncommitted changes and `-2`, `-3` and so on for a repeat.
const rangeReportPattern = new RegExp(
  `^(?<base>${commitIdSource})\\.\\.(?<head>${commitIdSource})(?<dirty>-dirty)?(?:-[1-9]\\d*)?\\.md$`,
  'u',
);

export const readReportRange = (
  name: string,
): { base: string; head: string; isDirty: boolean } | undefined => {
  const groups = rangeReportPattern.exec(name)?.groups;
  const base = groups?.['base'];
  const head = groups?.['head'];
  const isDirty = groups?.['dirty'] !== undefined;

  return base === undefined || head === undefined ? undefined : { base, head, isDirty };
};
