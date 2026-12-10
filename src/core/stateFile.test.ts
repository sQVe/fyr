import { join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { it } from '@effect/vitest';
import { Effect, FileSystem, Layer, PlatformError } from 'effect';
import { SecureRandom } from 'effect/crypto';
import { describe, expect } from 'vitest';

import { makeTemporaryFolder } from '../../tests/temporaryFolders.ts';
import { readTextIfPresent, writeWhole } from './stateFile.ts';

const fileLayers = Layer.merge(NodeFileSystem.layer, SecureRandom.layerWebCrypto);

describe('readTextIfPresent', () => {
  it.effect('returns undefined when the file does not exist', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-state-file-');

      expect(yield* readTextIfPresent(join(folder, 'missing.json'))).toBeUndefined();
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('returns the text of an existing file', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-state-file-');
      const file = join(folder, 'state.json');
      const fileSystem = yield* FileSystem.FileSystem;

      yield* fileSystem.writeFileString(file, '{"ok":true}');

      expect(yield* readTextIfPresent(file)).toBe('{"ok":true}');
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('passes on a failure other than a missing file', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-state-file-');
      const failure = yield* Effect.flip(readTextIfPresent(folder));

      expect(PlatformError.isPlatformError(failure)).toBe(true);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

describe('writeWhole', () => {
  it.effect('replaces a file without leaving a part file behind', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-state-file-');
      const file = join(folder, 'state.json');
      const fileSystem = yield* FileSystem.FileSystem;

      yield* writeWhole(file, 'first');
      yield* writeWhole(file, 'second');

      expect(yield* fileSystem.readFileString(file)).toBe('second');
      expect(yield* fileSystem.readDirectory(folder)).toEqual(['state.json']);
    }).pipe(Effect.provide(fileLayers)),
  );

  it.effect('applies the requested file mode to the written file', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-state-file-');
      const file = join(folder, 'secret.json');
      const fileSystem = yield* FileSystem.FileSystem;

      yield* writeWhole(file, 'secret', { mode: 0o600 });

      const info = yield* fileSystem.stat(file);

      expect(info.mode & 0o777).toBe(0o600);
    }).pipe(Effect.provide(fileLayers)),
  );

  it.effect('removes the part file when renaming fails', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-state-file-');
      const file = join(folder, 'target');
      const fileSystem = yield* FileSystem.FileSystem;

      yield* fileSystem.makeDirectory(file);

      const failure = yield* Effect.flip(writeWhole(file, 'value'));
      const names = yield* fileSystem.readDirectory(folder);

      expect(PlatformError.isPlatformError(failure)).toBe(true);
      expect(names).toEqual(['target']);
    }).pipe(Effect.provide(fileLayers)),
  );
});
