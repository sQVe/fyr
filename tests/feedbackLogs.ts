import { join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { Effect, FileSystem } from 'effect';
import type { PlatformError } from 'effect/PlatformError';

interface LogFile {
  path: string;
  text: string;
}

interface ReadWithLogs<Value> {
  value: Value;
  // The folders that the read made in the temporary folder, and the files in them.
  logFolders: string[];
  logFiles: LogFile[];
}

const listSorted = (fileSystem: FileSystem.FileSystem, folder: string) =>
  fileSystem
    .readDirectory(folder)
    .pipe(Effect.map((names) => names.toSorted().map((name) => join(folder, name))));

const readLogFiles = (fileSystem: FileSystem.FileSystem, folders: string[]) =>
  Effect.forEach(folders, (folder) => listSorted(fileSystem, folder)).pipe(
    Effect.map((paths) => paths.flat()),
    Effect.flatMap((paths) =>
      Effect.forEach(paths, (path) =>
        fileSystem.readFileString(path).pipe(Effect.map((text) => ({ path, text }))),
      ),
    ),
  );

// Runs `read` with a new temporary folder on the real file system, and returns what it wrote
// there. The folder is removed when the read ends.
export const readWithLogs = <Value, Failure, Services>(
  read: (temporaryFolder: string) => Effect.Effect<Value, Failure, Services>,
): Effect.Effect<
  ReadWithLogs<Value>,
  Failure | PlatformError,
  Exclude<Services, FileSystem.FileSystem>
> =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const temporaryFolder = yield* fileSystem.makeTempDirectoryScoped();
      const value = yield* read(temporaryFolder);
      const logFolders = yield* listSorted(fileSystem, temporaryFolder);
      const logFiles = yield* readLogFiles(fileSystem, logFolders);

      return { value, logFolders, logFiles };
    }),
  ).pipe(Effect.provide(NodeFileSystem.layer));

// The path of the full log of a job in the first folder that a read made.
export const logPathIn = (logFolders: string[], jobId: number): string =>
  join(logFolders[0] ?? '<no log folder>', `job-${jobId}.log`);
