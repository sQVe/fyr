import { join } from 'node:path';

import { Effect, PlatformError, Result, Schema } from 'effect';
import type { FileSystem } from 'effect';

import { isLoopError, isMissingPath } from './paths.ts';
import { InstallError } from './plan.ts';
import { readUtf8Text } from './utf8.ts';

const manifestSchema = Schema.Struct({
  dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});

const installedManifestSchema = Schema.Struct({ version: Schema.String });

const decodeManifest = Schema.decodeUnknownResult(Schema.fromJsonString(manifestSchema));

const decodeInstalledManifest = Schema.decodeUnknownResult(
  Schema.fromJsonString(installedManifestSchema),
);

const decodeOrFail = <Value>(
  decoded: Result.Result<Value, Schema.SchemaError>,
): Effect.Effect<Value, InstallError> =>
  Effect.fromResult(
    Result.mapError(decoded, (error) => new InstallError({ message: error.message })),
  );

const readManifestText = Effect.fn('readManifestText')(function* (
  path: string,
): Effect.fn.Return<string, PlatformError.PlatformError | InstallError, FileSystem.FileSystem> {
  const text = yield* readUtf8Text(path);

  if (text === undefined) {
    return yield* new InstallError({ message: `${path} is not valid UTF-8` });
  }

  return text;
});

const isUnreadablePackagePath = (error: unknown): error is PlatformError.PlatformError => {
  if (!PlatformError.isPlatformError(error)) {
    return false;
  }

  return isMissingPath(error) || isLoopError(error);
};

const readInstalledVersion = Effect.fn('readInstalledVersion')(function* (
  source: string,
  name: string,
): Effect.fn.Return<
  string | undefined,
  PlatformError.PlatformError | InstallError,
  FileSystem.FileSystem
> {
  const manifestPath = join(source, 'node_modules', name, 'package.json');

  const text = yield* readManifestText(manifestPath).pipe(
    Effect.catchIf(isUnreadablePackagePath, () => Effect.undefined),
  );

  if (text === undefined) {
    return undefined;
  }

  const manifest = yield* decodeOrFail(decodeInstalledManifest(text));

  return manifest.version;
});

// The runtime packages that `package.json` pins in `source` and that `pnpm install` has not
// installed there at that version. A pin is an exact version, so a range never matches.
export const listPackageProblems = Effect.fn('listPackageProblems')(function* (
  source: string,
): Effect.fn.Return<string[], PlatformError.PlatformError | InstallError, FileSystem.FileSystem> {
  const manifestPath = join(source, 'package.json');
  const text = yield* readManifestText(manifestPath);
  const manifest = yield* decodeOrFail(decodeManifest(text));
  const pins = Object.entries(manifest.dependencies ?? {});
  const problems: string[] = [];

  for (const [name, pin] of pins) {
    const installed = yield* readInstalledVersion(source, name);

    if (installed === undefined) {
      problems.push(`the package '${name}' is not installed`);
    } else if (installed !== pin) {
      problems.push(`the package '${name}' is ${installed}, not ${pin}`);
    }
  }

  return problems;
});
